"""Metlink Explorer v2: a data service for the Metlink cards.

Static timetables live in SQLite and are refreshed daily. Cards receive live
data over authenticated Home Assistant websocket commands, and an alert
sensor keeps the alerts feed updated independently.
"""
from __future__ import annotations

import logging
from datetime import datetime, timedelta
from pathlib import Path

from homeassistant.components.frontend import add_extra_js_url
from homeassistant.components.http import StaticPathConfig
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ConfigEntryError
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.event import async_track_time_interval
from homeassistant.loader import async_get_integration
from homeassistant.util import dt as dt_util

from .const import (
    CONF_AIS_KEY,
    CONF_METLINK_KEY,
    DOMAIN,
    EVENT_TAB_INDICATOR_CHANGED,
    FRONTEND_URL_BASE,
    METLINK_BASE_URL,
    STATIC_CHECK_INTERVAL_HOURS,
    STATIC_DB_FILENAME,
)
from .core.ais import AisService
from .core.http import MetlinkHttpClient
from .core.realtime import RealtimeService
from .core.service import MetlinkService
from .core.static_sync import StaticSync
from .core.store import Store
from .user_settings import UserSettings
from .websocket import async_register_commands

_LOGGER = logging.getLogger(__name__)

FRONTEND_DIR = Path(__file__).parent / "frontend"
CARD_FILES = (
    "metlink-settings.js",
    "metlink-departure-board-card.js",
    "metlink-map-card.js",
    "metlink-tab-indicator.js",
)


async def async_setup(hass: HomeAssistant, config: dict) -> bool:
    # Cards must load even if an entry fails to set up (for example a leftover version 1 entry).
    await _async_register_frontend(hass)
    return True


async def _async_register_frontend(hass: HomeAssistant) -> None:
    domain_data = hass.data.setdefault(DOMAIN, {})
    domain_data.setdefault("user_settings", UserSettings(hass))
    if domain_data.get("frontend"):
        return
    version = (await async_get_integration(hass, DOMAIN)).version
    await hass.http.async_register_static_paths(
        [StaticPathConfig(FRONTEND_URL_BASE, str(FRONTEND_DIR), cache_headers=False)]
    )
    for name in CARD_FILES:
        add_extra_js_url(hass, f"{FRONTEND_URL_BASE}/{name}?v={version}")
    async_register_commands(hass)
    domain_data["frontend"] = True


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    if not entry.data.get(CONF_METLINK_KEY):
        raise ConfigEntryError(
            "This is a version 1 Metlink Explorer entry, which version 2 cannot use. "
            "Delete it, then add Metlink Explorer again."
        )
    if hass.data.get(DOMAIN, {}).get("service") is not None:
        raise ConfigEntryError("Only one Metlink Explorer entry is supported. Delete the extra entries.")
    session = async_get_clientsession(hass)
    db_path = Path(hass.config.path(STATIC_DB_FILENAME))

    store = Store(db_path)
    sync = StaticSync(session, store, db_path)
    await sync.async_open()

    http = MetlinkHttpClient(session, entry.data[CONF_METLINK_KEY], base_url=METLINK_BASE_URL)
    realtime = RealtimeService(
        http,
        spawn=lambda coro: entry.async_create_background_task(hass, coro, "metlink_explorer_realtime"),
    )
    ais = AisService(
        session,
        entry.data.get(CONF_AIS_KEY) or "",
        spawn=lambda coro: entry.async_create_background_task(hass, coro, "metlink_explorer_ais"),
    )
    service = MetlinkService(store, sync, realtime, dt_util.now, ais)
    await service.async_reload_index()

    async def refresh_static(_now: datetime | None = None) -> None:
        result = await sync.async_sync()
        if result.status == "updated":
            await service.async_reload_index()
        elif result.status == "failed":
            _LOGGER.warning("Static timetable check failed; keeping the existing data")

    # The first download takes a while, so it must not hold up Home Assistant's startup.
    entry.async_create_background_task(hass, refresh_static(), "metlink_explorer_static_sync")
    entry.async_on_unload(
        async_track_time_interval(hass, refresh_static, timedelta(hours=STATIC_CHECK_INTERVAL_HOURS))
    )

    hass.data.setdefault(DOMAIN, {})["service"] = service
    hass.data[DOMAIN]["entry"] = entry
    await _async_register_frontend(hass)
    await hass.config_entries.async_forward_entry_setups(entry, ["sensor"])
    hass.bus.async_fire(EVENT_TAB_INDICATOR_CHANGED)
    entry.async_on_unload(entry.add_update_listener(_async_reload))
    return True


async def _async_reload(hass: HomeAssistant, entry: ConfigEntry) -> None:
    await hass.config_entries.async_reload(entry.entry_id)


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    if not await hass.config_entries.async_unload_platforms(entry, ["sensor"]):
        return False
    service: MetlinkService | None = hass.data.get(DOMAIN, {}).pop("service", None)
    hass.data.get(DOMAIN, {}).pop("entry", None)
    hass.bus.async_fire(EVENT_TAB_INDICATOR_CHANGED)
    if service is not None:
        await service.realtime.async_stop()
        if service.ais is not None:
            await service.ais.async_stop()
        await service.store.close()
    return True
