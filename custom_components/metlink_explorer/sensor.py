"""Network-wide Metlink service alert sensor."""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from homeassistant.components.sensor import SensorEntity
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .const import DOMAIN
from .core.service import MetlinkService


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    service: MetlinkService = hass.data[DOMAIN]["service"]
    async_add_entities([MetlinkAlertsSensor(entry, service)])


class MetlinkAlertsSensor(SensorEntity):
    """Count active alerts and expose their details."""

    _attr_has_entity_name = True
    _attr_translation_key = "active_alerts"
    _attr_icon = "mdi:alert"
    _attr_should_poll = False

    def __init__(self, entry: ConfigEntry, service: MetlinkService) -> None:
        self._attr_unique_id = f"{entry.entry_id}_active_alerts"
        self._service = service
        self._received_update = False

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        self._received_update = False
        self.async_on_remove(
            self._service.realtime.subscribe(
                self._handle_update, feeds=frozenset({"alerts"}), notify_errors=True
            )
        )

    def _handle_update(self, _feed: str) -> None:
        self._received_update = True
        self.async_write_ha_state()

    @property
    def available(self) -> bool:
        return self._received_update and self._service.realtime.state["alerts"].ok

    @property
    def native_value(self) -> int:
        return len(self._service.alerts())

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        last_success = self._service.realtime.state["alerts"].last_success
        return {
            "last_successful_update": (
                datetime.fromtimestamp(last_success, timezone.utc).isoformat()
                if last_success is not None else None
            ),
            "alerts": self._service.alerts(),
        }
