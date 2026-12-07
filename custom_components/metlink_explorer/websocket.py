"""Home Assistant websocket commands (all authenticated, HA frontend only)."""
from __future__ import annotations

import logging
from typing import Any

from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.event import async_track_state_change_event

from .const import (
    CONF_ALERT_TAB_COLOR,
    CONF_ALERT_TAB_PATH,
    DEFAULT_ALERT_TAB_COLOR,
    DOMAIN,
    EVENT_TAB_INDICATOR_CHANGED,
)
from .core import api
from .core.service import MetlinkService

_LOGGER = logging.getLogger(__name__)

PREFIX = f"{DOMAIN}/"
SUBSCRIPTIONS = ("subscribe_vehicles", "subscribe_departures", "subscribe_alerts")
SETTINGS_COMMANDS = ("get_settings", "save_settings")
TAB_COMMAND = "subscribe_tab_indicator"


def _service(hass: HomeAssistant) -> MetlinkService | None:
    return hass.data.get(DOMAIN, {}).get("service")


def _make_handler(command: str):
    async def handler(hass: HomeAssistant, connection: Any, msg: dict[str, Any]) -> None:
        if command == TAB_COMMAND:
            _subscribe_tab_indicator(hass, connection, msg["id"])
            return
        if command in SETTINGS_COMMANDS:
            settings = hass.data.get(DOMAIN, {}).get("user_settings")
            user_id = getattr(getattr(connection, "user", None), "id", None)
            if settings is None:
                connection.send_error(msg["id"], "not_ready", "Metlink Explorer settings are not ready")
                return
            if not isinstance(user_id, str) or not user_id:
                connection.send_error(msg["id"], "unauthorized", "An authenticated Home Assistant user is required")
                return
            try:
                if command == "get_settings":
                    connection.send_result(msg["id"], await settings.async_get(user_id))
                else:
                    await settings.async_set(user_id, msg.get("key"), msg.get("value"))
                    connection.send_result(msg["id"])
            except ValueError as err:
                connection.send_error(msg["id"], "invalid_format", str(err))
            except Exception:
                _LOGGER.exception("Metlink user settings command failed")
                connection.send_error(msg["id"], "unknown_error", "Request failed")
            return

        service = _service(hass)
        if service is None:
            connection.send_error(msg["id"], "not_ready", "Metlink Explorer is not set up")
            return
        try:
            if command in SUBSCRIPTIONS:
                send = lambda data: connection.send_message(websocket_api.event_message(msg["id"], data))  # noqa: E731
                if command == "subscribe_vehicles":
                    unsub, kick = await api.subscribe_vehicles(service, msg, send)
                elif command == "subscribe_alerts":
                    unsub, kick = await api.subscribe_alerts(service, msg, send)
                else:
                    unsub, kick = await api.subscribe_departures(service, msg, send, _spawner(hass))
            else:
                connection.send_result(msg["id"], await api.run_command(service, command, msg))
                return
        except api.ApiError as err:
            connection.send_error(msg["id"], err.code, str(err))
            return
        except Exception:  # keep one bad request from affecting the connection
            _LOGGER.exception("Metlink command %s failed", command)
            connection.send_error(msg["id"], "unknown_error", "Request failed")
            return
        # HA calls this when the card unsubscribes or the socket closes.
        connection.subscriptions[msg["id"]] = unsub
        connection.send_result(msg["id"])
        kick()

    return websocket_api.async_response(handler)


@callback
def _subscribe_tab_indicator(hass: HomeAssistant, connection: Any, msg_id: int) -> None:
    registry = er.async_get(hass)
    remove_state = None

    @callback
    def send(_event=None) -> None:
        entry = hass.data.get(DOMAIN, {}).get("entry")
        options = entry.options if entry is not None else {}
        entity_id = (
            registry.async_get_entity_id("sensor", DOMAIN, f"{entry.entry_id}_active_alerts")
            if entry is not None else None
        )
        state = hass.states.get(entity_id) if entity_id else None
        value = state.state if state is not None else "unavailable"
        status = "alert" if value.isdecimal() and int(value) > 0 else (
            "clear" if value == "0" else "unavailable"
        )
        connection.send_message(websocket_api.event_message(msg_id, {
            "path": options.get(CONF_ALERT_TAB_PATH, ""),
            "color": options.get(CONF_ALERT_TAB_COLOR, DEFAULT_ALERT_TAB_COLOR),
            "status": status,
        }))

    @callback
    def refresh(_event=None) -> None:
        nonlocal remove_state
        if remove_state is not None:
            remove_state()
            remove_state = None
        entry = hass.data.get(DOMAIN, {}).get("entry")
        entity_id = (
            registry.async_get_entity_id("sensor", DOMAIN, f"{entry.entry_id}_active_alerts")
            if entry is not None else None
        )
        if entity_id:
            remove_state = async_track_state_change_event(hass, entity_id, send)
        send()

    remove_settings = hass.bus.async_listen(EVENT_TAB_INDICATOR_CHANGED, refresh)
    remove_registry = hass.bus.async_listen(er.EVENT_ENTITY_REGISTRY_UPDATED, refresh)

    @callback
    def unsubscribe() -> None:
        remove_settings()
        remove_registry()
        if remove_state is not None:
            remove_state()

    connection.subscriptions[msg_id] = unsubscribe
    connection.send_result(msg_id)
    refresh()


def _spawner(hass: HomeAssistant):
    def spawn(coro) -> None:
        hass.async_create_background_task(_guard(coro), "metlink_explorer_departures")

    return spawn


async def _guard(coro) -> None:
    try:
        await coro
    except Exception:
        _LOGGER.exception("Metlink departures refresh failed")


def _accept(msg: dict[str, Any]) -> dict[str, Any]:
    """HA calls the schema on every message; validation happens in core.api."""
    return msg


def async_register_commands(hass: HomeAssistant) -> None:
    for name in (*api.COMMANDS, *SUBSCRIPTIONS, *SETTINGS_COMMANDS, TAB_COMMAND):
        websocket_api.async_register_command(hass, PREFIX + name, _make_handler(name), schema=_accept)
