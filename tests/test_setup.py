import asyncio
import json
from pathlib import Path

import aiohttp
from aiohttp import web
from aiohttp.test_utils import TestServer

from custom_components.metlink_explorer import config_flow
from custom_components.metlink_explorer.const import DOMAIN

PKG = Path(config_flow.__file__).parent


def test_manifest_and_translations_are_consistent():
    manifest = json.loads((PKG / "manifest.json").read_text())
    assert manifest["domain"] == DOMAIN and manifest["config_flow"] is True
    assert {"frontend", "http", "websocket_api"} <= set(manifest["dependencies"])
    strings = json.loads((PKG / "strings.json").read_text())
    assert strings == json.loads((PKG / "translations" / "en.json").read_text())
    fields = set(strings["config"]["step"]["user"]["data"])
    assert fields == {
        config_flow.CONF_METLINK_KEY, config_flow.CONF_AIS_KEY,
        config_flow.CONF_ALERT_TAB_PATH, config_flow.CONF_ALERT_TAB_COLOR,
    }
    assert "invalid_auth" in strings["config"]["error"]


def test_legacy_entry_is_rejected_and_cards_register_without_an_entry():
    import custom_components.metlink_explorer as integration
    from homeassistant.exceptions import ConfigEntryError

    class Entry:
        data = {"transport_type": "bus"}

    class Hass:
        data = {}

    try:
        asyncio.run(integration.async_setup_entry(Hass(), Entry()))
        raise AssertionError("legacy entry was accepted")
    except ConfigEntryError as err:
        assert "version 1" in str(err)

    calls = []

    async def fake_register(hass):
        calls.append(hass)

    original = integration._async_register_frontend
    integration._async_register_frontend = fake_register
    try:
        assert asyncio.run(integration.async_setup("hass", {})) is True
    finally:
        integration._async_register_frontend = original
    assert calls == ["hass"]


def test_integration_modules_import():
    import custom_components.metlink_explorer as integration

    assert callable(integration.async_setup_entry) and callable(integration.async_unload_entry)
    assert (PKG / "frontend" / integration.CARD_FILES[0]).exists()


def test_unload_preserves_service_if_sensor_platform_cannot_unload():
    from types import SimpleNamespace
    from unittest.mock import AsyncMock, Mock

    import custom_components.metlink_explorer as integration

    async def main():
        service = SimpleNamespace(
            realtime=SimpleNamespace(async_stop=AsyncMock()),
            ais=None,
            store=SimpleNamespace(close=AsyncMock()),
        )
        platforms = SimpleNamespace(async_unload_platforms=AsyncMock(return_value=False))
        hass = SimpleNamespace(
            data={DOMAIN: {"service": service}},
            config_entries=platforms,
            bus=SimpleNamespace(async_fire=Mock()),
        )
        entry = object()

        assert not await integration.async_unload_entry(hass, entry)
        assert hass.data[DOMAIN]["service"] is service
        service.realtime.async_stop.assert_not_awaited()

        platforms.async_unload_platforms.return_value = True
        assert await integration.async_unload_entry(hass, entry)
        assert "service" not in hass.data[DOMAIN]
        service.realtime.async_stop.assert_awaited_once()
        service.store.close.assert_awaited_once()

    asyncio.run(main())


def test_tab_options_can_be_added_changed_and_cleared():
    from types import SimpleNamespace

    async def main():
        entry = SimpleNamespace(options={})
        flow = config_flow.MetlinkExplorerOptionsFlow(entry)
        form = await flow.async_step_init()
        assert form["type"] == "form"
        result = await flow.async_step_init({
            "alert_tab_path": " /dashboard-transport/metlink/ ",
            "alert_tab_color": [1, 2, 3],
        })
        assert result["data"] == {
            "alert_tab_path": "/dashboard-transport/metlink",
            "alert_tab_color": [1, 2, 3],
        }
        entry.options = result["data"]
        form = await config_flow.MetlinkExplorerOptionsFlow(entry).async_step_init()
        assert form["data_schema"]({}) == entry.options
        result = await flow.async_step_init({"alert_tab_path": ""})
        assert result["data"]["alert_tab_path"] == ""

        for invalid in ("https://example.com/lovelace/bus", "/lovelace", "//host/view", "/lovelace/bus?x=1"):
            result = await flow.async_step_init({"alert_tab_path": invalid})
            assert result["errors"]["alert_tab_path"] == "invalid_tab_path"

    asyncio.run(main())


def test_initial_setup_saves_tab_options_separately_from_keys(monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    async def main():
        flow = config_flow.MetlinkExplorerConfigFlow()
        flow.hass = SimpleNamespace()
        monkeypatch.setattr(config_flow, "async_get_clientsession", lambda _hass: None)
        monkeypatch.setattr(config_flow, "validate_metlink_key", AsyncMock(return_value=None))
        monkeypatch.setattr(flow, "async_set_unique_id", AsyncMock())
        monkeypatch.setattr(flow, "_abort_if_unique_id_configured", lambda: None)
        result = await flow.async_step_user({
            "metlink_api_key": " key ",
            "aisstream_api_key": "",
            "alert_tab_path": "/lovelace/transport",
            "alert_tab_color": [255, 167, 38],
        })
        assert result["data"] == {"metlink_api_key": "key", "aisstream_api_key": ""}
        assert result["options"] == {
            "alert_tab_path": "/lovelace/transport",
            "alert_tab_color": [255, 167, 38],
        }

    asyncio.run(main())


def check_key(status):
    async def main():
        seen = {}

        async def handler(request):
            seen["key"] = request.headers.get("x-api-key")
            return web.Response(status=status)

        app = web.Application()
        app.router.add_get("/gtfs-rt/servicealerts", handler)
        async with TestServer(app) as server:
            original = config_flow.METLINK_BASE_URL
            config_flow.METLINK_BASE_URL = str(server.make_url("")).rstrip("/")
            try:
                async with aiohttp.ClientSession() as session:
                    return await config_flow.validate_metlink_key(session, "abc"), seen
            finally:
                config_flow.METLINK_BASE_URL = original

    return asyncio.run(main())


def test_key_validation_outcomes():
    assert check_key(200) == (None, {"key": "abc"})
    assert check_key(429)[0] is None  # busy, but the key was accepted
    assert check_key(401)[0] == "invalid_auth"
    assert check_key(403)[0] == "invalid_auth"
    assert check_key(503)[0] == "cannot_connect"


def test_unreachable_api_reports_cannot_connect():
    async def main():
        original = config_flow.METLINK_BASE_URL
        config_flow.METLINK_BASE_URL = "http://127.0.0.1:1"
        try:
            async with aiohttp.ClientSession() as session:
                return await config_flow.validate_metlink_key(session, "abc")
        finally:
            config_flow.METLINK_BASE_URL = original

    assert asyncio.run(main()) == "cannot_connect"
