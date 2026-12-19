# /// script
# requires-python = ">=3.14,<3.15"
# dependencies = ["homeassistant==2026.12.2"]
# ///
"""Run the package in Home Assistant Core against a loopback hook."""

import asyncio
import logging
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from aiohttp import ClientSession, web
from aiohttp.test_utils import TestServer
import yaml

from homeassistant import bootstrap, config_entries, loader, setup
from homeassistant.core import HomeAssistant


class ExampleLoader(yaml.SafeLoader):
    pass


async def check(config_dir: str) -> None:
    requests = []

    async def hook(request):
        assert request.headers["Authorization"] == "Bearer test-only"
        assert request.content_type == "application/json"
        requests.append((request.headers["Idempotency-Key"], await request.json()))
        return web.json_response({}, status=[201, 200, 409][len(requests) - 1])

    app = web.Application()
    app.router.add_post("/api/v1/hooks/fuel", hook)
    async with TestServer(app) as server, ClientSession() as session:
        secrets = {
            "checkin_fuel_url": str(server.make_url("/api/v1/hooks/fuel")),
            "checkin_fuel_auth": "Bearer test-only",
        }
        ExampleLoader.add_constructor("!secret", lambda _, node: secrets[node.value])
        config = yaml.load(Path(__file__).with_name("checkin-fuel.yaml").read_text(), Loader=ExampleLoader)
        hass = HomeAssistant(config_dir)
        hass.config.skip_pip = True
        loader.async_setup(hass)
        hass.config_entries = config_entries.ConfigEntries(hass, config)
        try:
            assert await bootstrap.async_load_base_functionality(hass)
            with patch("homeassistant.components.rest_command.services.async_get_clientsession", return_value=session):
                assert await setup.async_setup_component(hass, "rest_command", config)
            assert await setup.async_setup_component(hass, "script", config)
            await hass.async_start()
            data = {
                "receipt_id": "station-8-purchase-42",
                "currency": "EUR",
                "amount_minor": "3799",
                "odometer_km": "45000",
                "liters": "23.875",
                "tank": "partial",
                "day": "2026-02-28",
            }
            async def submit(receipt_id):
                return await hass.services.async_call(
                    "script", "checkin_log_fill_up", {**data, "receipt_id": receipt_id},
                    blocking=True, return_response=True,
                )

            for status in (201, 200):
                assert await submit(data["receipt_id"]) == {"status": status}
            assert len(requests) == 2 and requests[0] == requests[1]
            key, body = requests[0]
            assert key.startswith("ha-fuel-") and len(key) == 72
            assert body == {
                "ledgerCurrency": "EUR",
                "amountMinor": "3799",
                "odometerKm": "45000",
                "liters": "23.875",
                "tank": "partial",
                "date": "2026-02-28",
            }
            # Deliberately provoke failures without printing Home Assistant traces.
            logging.disable(logging.CRITICAL)
            try:
                for receipt in ("", "unknown", "other-transaction"):
                    assert await submit(receipt) == {}
                assert len(requests) == 3 and requests[-1][0] != key
            finally:
                logging.disable(logging.NOTSET)
        finally:
            await hass.async_stop(force=True)


if __name__ == "__main__":
    with TemporaryDirectory() as directory:
        asyncio.run(check(directory))
