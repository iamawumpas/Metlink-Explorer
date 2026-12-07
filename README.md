<table>
  <tr>
    <td>
      <img src="https://raw.githubusercontent.com/iamawumpas/Metlink-Explorer/main/custom_components/metlink_explorer/assets/logo%20(256x256).png" alt="Metlink Explorer Logo" width="auto" height="100px">
    </td>
    <td>
      <h1>Metlink Explorer</h1>
      Let's do public transport!<img width="550" height="0">
    </td>
  </tr>
  <tr>
    <td colspan="2" style="border: none; padding-top: 0.5em;">
  <strong>Version:</strong> 2.11.0
    </td>
  </tr>
</table>

A Home Assistant custom integration that brings Wellington public transport from the Metlink Open Data API into Home Assistant as a data service for dashboard cards.

> **Version 2 is a rebuild and is not compatible with version 1.** Entities, setup options and card configuration have all changed. See the [changelog](CHANGELOG.md) for what changed and why. Version 1 code is no longer included in this repository.

# Why this integration?

Simply put I got frustrated :smile:

I don't like the Metlink website and phone app, and I tried the Metlink Wellington Transport for Home Assistant integration, and got frustrated trying to make it do things the entities couldn't/wouldn't/probably shouldn't do.

It also turns out that while the Metlink API uses the GTFS standard for publishing its scheduling data and real-time data, it does not fully conform to the standard. The result is many fields do not behave the way they were meant to, contain different data, or data is formatted incorrectly.

So, I wanted an integration that gathers all of the data, fixes many of these problems, and serves it to custom cards. The way I want.

## Features

- **Departure board**: search for several stops (up to 8), each shown as a coloured chip, and choose where you are heading from each ("Towards Courtenay Place"). Each stop starts with its next 3 departures; click its heading to expand it independently and scroll through additional departures. Expanded stops collapse after 60 seconds without scrolling. Departures are grouped by stop, with every route and the destination on each row. Delays, early running, cancellations and skipped stops are merged in, and departures after today show the day ("Tue 08:43 AM").
- **Whole network timetable**: all Metlink routes and stops are downloaded once, stored on disk and checked for changes every day. Bus, train, ferry and cable car are included, and school buses are flagged.
- **Gentle on the API**: vehicle positions and trip updates are requested only while a card is open. The alert sensor keeps the alerts feed updated, and one failing feed never stops another.
- **Live map**: the `metlink-map-card` shows live buses, trains and ferries, route lines and stops on a Leaflet map limited to the Wellington region. Use the mode buttons (Bus, Train, Ferry, Cable car) and the Filters panel to choose routes, route colours, stop colour and size, the map style and how much to darken it. Toggle a selected bus-route chip to show or hide that route; use its palette icon to change its colour or × to remove it. Select Home Assistant zones to display with their Home Assistant icons and friendly-name labels, and resize their markers from 50% to 150%. Your Home zone is shown by default. Until you choose a transport option, it is otherwise just a map.
- **Service alerts**: the map shows an alerts button when alerts affect your selection. Alerts are colour coded by severity. The Active service alerts sensor counts all currently active network alerts. Its `alerts` attribute includes each alert's ID, header, description, severity, cause, effect, active periods, and affected route, mode, stop and trip IDs; `last_successful_update` records when the feed was last fetched. The sensor updates approximately every three minutes and is unavailable if the feed fails or has not yet been fetched. Alert details can increase Home Assistant recorder storage; exclude the sensor from recorder if history is not needed.
- **Dashboard tab indicator**: optionally colour one dashboard view's icon when any network alert is active. Set the view path and alert colour during setup or later under **Settings > Devices & services > Metlink Explorer > Configure**. Open the desired tab and copy the path from the address bar (for example `/lovelace/transport`), without the server address or query string. Leave the path blank to disable the indicator. The icon is red when alert data is unavailable. Home Assistant frontend changes may require updates to the indicator; existing custom scripts are unaffected.
- **Ferries via AISStream**: ferry positions come from one shared AISStream connection (the AISStream key is optional). It only runs while a map card is open and can never affect the bus and train data.
- **Personal card choices**: the integration is a data service. Your choices are saved to your Home Assistant user, so they follow you between browsers and devices. Existing browser-saved choices are imported the first time that user opens a card.

Add the cards from the dashboard card picker: **Metlink Departure Board** and **Metlink Map**.

### Card options (YAML)

All options are optional.

**Metlink Departure Board** (`custom:metlink-departure-board-card`)

![Metlink Departure Board showing expandable stop departures](docs/images/metlink-departure-board-card.png)

| Option | Meaning |
|---|---|
| `height` | Card height in pixels (`500`) or any CSS size (`60vh`). Without it, drag the bottom-right corner to resize. |
| `records` | Show only the next N departures for each stop, for example `3`. |
| `limit` | Departures fetched per stop. Default 10. |
| `id` | Gives this card its own saved choices if you use more than one. |
| `map_id` | The `id` of the map card whose route colours the board should follow. |

**Metlink Map** (`custom:metlink-map-card`)

![Metlink Map showing live transit, routes, zones, and map filters](docs/images/metlink-map-card.png)

| Option | Meaning |
|---|---|
| `height` | Fixed height. Without it, the map fills the screen height. |
| `basemap` | Map style. |
| `popup_theme` | Popup theme. |
| `dim` | How much to darken the map. |
| `start_zoom` | Zoom the map opens at (8 to 19, default 14), centred on your home. |
| `stop_color`, `stop_size` | Stop marker colour and size. |
| `routes` | Routes to show at start. |
| `modes` | Modes to show at start, for example `[bus, train]`. |
| `id` | Gives this card its own saved choices if you use more than one. |

## Data sources

Metlink data is published by the Greater Wellington Regional Council under the Creative Commons Attribution 4.0 licence. Live ferry positions come from [AISStream](https://aisstream.io/), which publishes no formal terms. The map credits both.


## Why this integration?
Simply put I got frustrated :smile: trying to make my dashboard do things the entities couldn't/wouldn't/probably shouldn't do. It turns out that while the Metlink API uses the GTFS standard for publishing its scheduling data and real-time data, it does not fully conform to the standard. The result is many fields do not behave the way they were meant to, contain different data, or data is formatted incorrectly. I wanted an integration that gathers all of the data, fixes many of these problems, and serves it to custom cards.


## Installation

You can install Metlink Explorer either manually or through Home Assistant Marketplace as a custom repository.

### Option A — Manual Installation

1. Download or clone this repository
2. Copy the entire `custom_components/metlink_explorer` directory into your Home Assistant `config/custom_components` folder
  - Final path should be: `<config>/custom_components/metlink_explorer`
3. Restart Home Assistant
4. Go to **Settings** > **Devices & Services** > **Add Integration**
5. Search for "Metlink Explorer" and follow the setup wizard

### Option B — Install via Marketplace (Custom Repository)

Starting with Home Assistant 2026.11, the **Marketplace** is included with Home Assistant and replaces the separately installed HACS custom integration. Connect a GitHub account when prompted to add a custom repository.

1. In Home Assistant, go to **Settings** > **Marketplace**
2. Select **Add from link** in the upper-right corner
3. Under **GitHub link**, enter: `https://github.com/iamawumpas/Metlink-Explorer`
4. Select **Add**. If prompted for the content type, choose **Integration** and add it again
5. Open "Metlink Explorer" from the Marketplace list and select **Install** or **Download**
6. Restart Home Assistant when prompted
7. Go to **Settings** > **Devices & Services** > **Add Integration**
8. Search for "Metlink Explorer" and complete the setup

## Home Assistant 2026.10 and older

Older Home Assistant versions use HACS rather than the built-in Marketplace. Follow the [HACS setup guide](https://hacs.xyz/docs/setup/download/) and then use HACS's **Custom repositories** option with `https://github.com/iamawumpas/Metlink-Explorer`, category **Integration**, to install this integration.

After upgrading to Home Assistant 2026.11, your existing HACS installation and custom repositories are carried into the Marketplace automatically; do not install HACS again.

## Setup Process

1. **API keys**: Enter your Metlink Open Data API key (get one free from [Metlink Developer Portal](https://opendata.metlink.org.nz/)). The AISStream key is optional; [create a free AISStream account](https://aisstream.io/account) to obtain one for live ferry tracking.
2. **Wait for the first timetable download**: it runs in the background and can take several minutes. Home Assistant is not held up.
3. **Add the card**: edit a dashboard, add the **Metlink Departure Board** card, search for your stop and choose where you are heading.

You can change the keys later from the integration's **Reconfigure** option.

## Development

See [CHANGELOG.md](CHANGELOG.md) for development progress and version history.

## Support

- **Issues**: [GitHub Issues](https://github.com/iamawumpus/Metlink-Explorer/issues)  
- **API Documentation**: [Metlink Open Data Portal](https://opendata.metlink.org.nz/) · [AISStream Documentation](https://aisstream.io/documentation)
- **Home Assistant**: [Custom Components Documentation](https://developers.home-assistant.io/docs/creating_component_index/)


## Acknowledgments
Inspiration for this integration goes to the following community integrations:
 - GTFS2 for Static and RealTime Public transport status collecting in Home Assistant https://github.com/vingerha/gtfs2
 - Metlink Wellington Transport for Home Assistant https://github.com/make-all/metlink-nz

      Thanks for creating great tools and inspiring me to try my own.