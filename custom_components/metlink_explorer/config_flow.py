"""Configuration and options for Metlink Explorer."""
from __future__ import annotations

import logging
import re
from typing import Any

import aiohttp
import voluptuous as vol
from homeassistant.config_entries import ConfigEntry, ConfigFlow, ConfigFlowResult, OptionsFlow
from homeassistant.core import callback
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.selector import ColorRGBSelector

from .const import (
    CONF_AIS_KEY,
    CONF_ALERT_TAB_COLOR,
    CONF_ALERT_TAB_PATH,
    CONF_METLINK_KEY,
    DEFAULT_ALERT_TAB_COLOR,
    DOMAIN,
    METLINK_BASE_URL,
)

_LOGGER = logging.getLogger(__name__)

SCHEMA = vol.Schema(
    {
        vol.Required(CONF_METLINK_KEY): str,
        vol.Optional(CONF_AIS_KEY, default=""): str,
    }
)

PATH_PATTERN = re.compile(r"^/[a-zA-Z0-9_-]+/[a-zA-Z0-9_-]+/?$")


def _tab_schema(options: dict[str, Any]) -> dict:
    return {
        vol.Optional(CONF_ALERT_TAB_PATH, default=options.get(CONF_ALERT_TAB_PATH, "")): str,
        vol.Optional(
            CONF_ALERT_TAB_COLOR, default=options.get(CONF_ALERT_TAB_COLOR, DEFAULT_ALERT_TAB_COLOR)
        ): ColorRGBSelector(),
    }


def _tab_options(user_input: dict[str, Any]) -> dict[str, Any]:
    path = user_input.get(CONF_ALERT_TAB_PATH, "").strip()
    if path and not PATH_PATTERN.fullmatch(path):
        raise ValueError("Invalid dashboard view path")
    return {
        CONF_ALERT_TAB_PATH: path.rstrip("/"),
        CONF_ALERT_TAB_COLOR: user_input.get(CONF_ALERT_TAB_COLOR, DEFAULT_ALERT_TAB_COLOR),
    }


async def validate_metlink_key(session: aiohttp.ClientSession, key: str) -> str | None:
    """Returns an error code, or None when the key works.

    429 means the key was accepted but the API is busy, so it is not an error.
    """
    try:
        async with session.get(
            f"{METLINK_BASE_URL}/gtfs-rt/servicealerts",
            headers={"x-api-key": key},
            timeout=aiohttp.ClientTimeout(total=20),
        ) as resp:
            if resp.status in (401, 403):
                return "invalid_auth"
            if resp.status >= 500:
                return "cannot_connect"
            return None
    except (aiohttp.ClientError, TimeoutError):
        return "cannot_connect"


class MetlinkExplorerConfigFlow(ConfigFlow, domain=DOMAIN):
    VERSION = 1

    @staticmethod
    @callback
    def async_get_options_flow(config_entry: ConfigEntry) -> OptionsFlow:
        return MetlinkExplorerOptionsFlow(config_entry)

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        errors: dict[str, str] = {}
        if user_input is not None:
            try:
                options = _tab_options(user_input)
            except ValueError:
                errors[CONF_ALERT_TAB_PATH] = "invalid_tab_path"
            if not errors:
                data = {
                    CONF_METLINK_KEY: user_input[CONF_METLINK_KEY].strip(),
                    CONF_AIS_KEY: user_input.get(CONF_AIS_KEY, "").strip(),
                }
                error = await validate_metlink_key(async_get_clientsession(self.hass), data[CONF_METLINK_KEY])
                if error is None:
                    await self.async_set_unique_id(DOMAIN)
                    self._abort_if_unique_id_configured()
                    return self.async_create_entry(title="Metlink Explorer", data=data, options=options)
                errors["base"] = error
        schema = vol.Schema({**SCHEMA.schema, **_tab_schema(user_input or {})})
        return self.async_show_form(step_id="user", data_schema=schema, errors=errors)

    async def async_step_reconfigure(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        entry = self._get_reconfigure_entry()
        errors: dict[str, str] = {}
        if user_input is not None:
            user_input = {k: v.strip() for k, v in user_input.items()}
            error = await validate_metlink_key(async_get_clientsession(self.hass), user_input[CONF_METLINK_KEY])
            if error is None:
                return self.async_update_reload_and_abort(entry, data_updates=user_input)
            errors["base"] = error
        return self.async_show_form(
            step_id="reconfigure",
            data_schema=self.add_suggested_values_to_schema(SCHEMA, entry.data),
            errors=errors,
        )


class MetlinkExplorerOptionsFlow(OptionsFlow):
    def __init__(self, entry: ConfigEntry) -> None:
        self._entry = entry

    async def async_step_init(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        errors: dict[str, str] = {}
        if user_input is not None:
            try:
                return self.async_create_entry(title="", data=_tab_options(user_input))
            except ValueError:
                errors[CONF_ALERT_TAB_PATH] = "invalid_tab_path"
        schema = vol.Schema(_tab_schema(user_input if user_input is not None else self._entry.options))
        return self.async_show_form(step_id="init", data_schema=schema, errors=errors)
