import asyncio
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import Mock

from custom_components.metlink_explorer.core.http import MetlinkRequestError
from custom_components.metlink_explorer.core.realtime import RealtimeService
from custom_components.metlink_explorer.core.service import MetlinkService
from custom_components.metlink_explorer.const import DOMAIN
from custom_components.metlink_explorer.sensor import MetlinkAlertsSensor, async_setup_entry
from tests.test_realtime import FakeHttp, PATHS


def test_sensor_platform_adds_one_network_sensor():
    async def main():
        service = object()
        hass = SimpleNamespace(data={DOMAIN: {"service": service}})
        entry = SimpleNamespace(entry_id="entry")
        added = []
        await async_setup_entry(hass, entry, added.extend)
        assert len(added) == 1
        assert isinstance(added[0], MetlinkAlertsSensor)
        assert added[0].unique_id == "entry_active_alerts"

    asyncio.run(main())


def test_alert_sensor_tracks_active_alerts_and_feed_failures():
    async def main():
        payload = {"entity": [
            {"id": "active", "alert": {
                "header_text": {"translation": [{"text": "Disruption"}]},
                "description_text": {"translation": [{"text": "Affects this stop"}]},
                "active_period": [{"start": 100, "end": 300}],
                "informed_entity": [{"stop_id": "S1"}],
            }},
            {"id": "future", "alert": {"active_period": [{"start": 500}]}},
        ]}
        http = FakeHttp({PATHS["a"]: payload})
        rt = RealtimeService(http, clock=lambda: 200)
        service = MetlinkService(None, None, rt, lambda: datetime.fromtimestamp(200, timezone.utc))
        sensor = MetlinkAlertsSensor(SimpleNamespace(entry_id="entry"), service)
        sensor.async_write_ha_state = Mock()
        removals = []
        sensor.async_on_remove = removals.append

        assert not sensor.available
        await sensor.async_added_to_hass()
        await asyncio.sleep(0)
        assert sensor.available
        assert sensor.native_value == 1
        attributes = sensor.extra_state_attributes
        assert attributes["last_successful_update"] == "1970-01-01T00:03:20+00:00"
        assert [alert["id"] for alert in attributes["alerts"]] == ["active"]
        assert attributes["alerts"][0]["description"] == "Affects this stop"
        assert attributes["alerts"][0]["stop_ids"] == ["S1"]
        assert http.calls == [PATHS["a"]]

        http.script[PATHS["a"]] = MetlinkRequestError("unavailable")
        await rt.poll_once("alerts")
        assert not sensor.available
        assert sensor.async_write_ha_state.call_count == 2
        http.script[PATHS["a"]] = {"entity": []}
        await rt.poll_once("alerts")
        assert sensor.available and sensor.native_value == 0
        assert sensor.extra_state_attributes["alerts"] == []

        for remove in removals:
            remove()
        await rt.async_stop()
        assert not rt.running

    asyncio.run(main())
