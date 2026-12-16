# Maicra

A self-hosted control panel for one Minecraft: Java Edition server, with an interface inspired by the Aternos panel. You run it on your own VPS (for example with Coolify), sign in with a one-time code sent to your email, and manage the server from the browser.

Unlike Aternos, the server does not shut down by itself when nobody is playing. Once you start it, it stays on until you press Stop. If you want, it can sleep while nobody is online instead (see below), which freezes it without stopping it.

## Features

- Start, stop and restart, with live status (Offline, Starting, Online, Stopping), players, RAM and uptime
- Minecraft EULA prompt on the first start
- Live console with command input, and the latest log with download
- Software and version picker: Vanilla, Snapshot, Paper, Spigot, Purpur, Fabric, Quilt, NeoForge and Forge. The right Java version is chosen from Mojang's own data
- Options page that edits `server.properties` (slots, gamemode, difficulty, whitelist, cracked mode, PVP, command blocks, fly, animals, monsters, villagers, nether, spawn protection, resource pack and more), plus timezone, Java version and the maximum and minimum RAM. The RAM picker only offers sizes the machine can give (it keeps 1 GB free for the system) and warns above 75% of the machine's memory. A change applies on the next start
- Properties page: edit the whole `server.properties` file as plain text and save it with a button (no autosave, no checks, so a typo is on you)
- A server card on the Options page where you write the description (MOTD) with Minecraft colors and styles and see it live, and upload the server icon (converted to the 64x64 PNG Minecraft expects)
- Reinstall (Options page): deletes every server file (worlds, plugins, configs, player lists, logs) and goes back to a fresh install of the newest Vanilla. It only works while the server is offline and asks you to type `REINSTALL`. The panel login, the accepted EULA, the RAM and the timezone are kept
- Mods, Plugins and Datapacks pages: each one is a folder of the server with drag and drop upload, download and delete, and no online search. **Mods** (the `mods` folder) appears only with Fabric, Quilt, NeoForge or Forge. **Plugins** (the `plugins` folder) appears only with Paper, Spigot or Purpur. **Datapacks** is always there and uses `<world>/datapacks`, where the world name comes from `level-name` in `server.properties`. Changes load on the next start (datapacks also with `/reload`)
- Sleep when empty (Options page, off by default): after 5 minutes to 3 hours without players the server is frozen, and it wakes up the moment a player connects, so joining feels the same. It saves CPU while nobody plays, but the RAM stays reserved. It uses the autopause feature of the itzg image. A console command or Stop wakes it first. On Spigot, also raise `settings.timeout-time` in `spigot.yml`, because its watchdog cannot be switched off from outside
- Players: whitelist, operators, banned players and banned IPs
- File manager: browse, upload (drag and drop), download, edit text files, create, rename and delete
- MCP page with separate AI access keys and optional console, log and command permissions

Not included for now: worlds, access sharing for other users, backups, searching public plugin and mod catalogs, and the mobile layout.

## How it works

```
Browser ──HTTPS──> Maicra panel (Fastify + React) ──/var/run/docker.sock──> itzg/minecraft-server container
                          │                                                          │
                          └────────────── shared volume mounted at /data ────────────┘
```

- The panel creates one Minecraft container from the `itzg/minecraft-server` image and starts, stops and watches it through the Docker API.
- Console commands, player counts and graceful shutdown use the `rcon-cli` tool inside the Minecraft container. The RCON port is never published. With Sleep when empty enabled, automatic player checks use `mc-monitor` over loopback instead: RCON can wake Java if a check overlaps with the pause. Names then come from the server's status sample, which may omit some players.
- Autopause also wakes for incoming connections such as Minecraft's multiplayer list pings, even if nobody joins. It sleeps again after two minutes without a join. A "Can't keep up" warning after waking can reflect the time Java spent frozen; the warning itself does not wake the server.
- Panel settings are kept in `/data/.maicra/state.json`. That folder is hidden from the Files page.
- The Minecraft container uses `restart: unless-stopped`. It comes back after a crash or a VPS reboot, and stays stopped after you press Stop.
- Options write straight to `server.properties`, and the panel does not pass property variables to the image, so your changes are not overwritten on start. The one exception is `max-tick-time`, which is set to `-1` while Sleep when empty is on: otherwise the watchdog would kill the server right after it wakes.

## Run it locally (no Docker needed)

You need Node.js 22 or newer.

```bash
npm install
cp .env.example .env      # then set RUNTIME=fake, LOGIN_EMAIL_MODE=console and DATA_DIR=./dev-data
npm run dev               # panel on http://localhost:5173, API on http://localhost:3000
```

`RUNTIME=fake` starts a pretend server that prints realistic log lines, so you can work on the interface without Docker or a Minecraft download. With `LOGIN_EMAIL_MODE=console`, sign in with the configured `ADMIN_EMAIL` and read the verification code in the API terminal. This mode binds the API to `127.0.0.1` and requires the fake runtime.

Useful commands: `npm test --workspace server`, `npm run typecheck`, `npm run build`.

## Connecting an AI client with MCP

1. Sign in to Maicra and open **MCP** in the sidebar. Choose **Create key** and name the assistant. Copy the key before closing the dialog. Maicra only stores its SHA-256 digest.
2. Add the server URL shown on the page to a client that supports remote **Streamable HTTP** with a Bearer token. The endpoint is `/mcp` on the panel's HTTPS domain. Use the key as the token, or set the HTTP header `Authorization: Bearer <key>` in your client's private settings. Keep it out of prompts and shared config files.
3. Choose the permissions for that key in the panel. Changes take effect on the next request. Reconnect clients that cache tool lists. Use **Revoke** to invalidate a panel key.

Only the signed-in owner manages keys. Each key can be given to a different assistant without sharing the admin session. An MCP key cannot sign in to the panel or use the admin API. The endpoint stays disabled while there are no keys.

**Commands grant full Minecraft console privileges.** This can change worlds, grant operator access or stop the server. Use a trusted assistant and review commands before allowing them. The panel labels command echoes with the key name. Reading console history or logs leaves a sleeping server asleep. Sending a command wakes it.

### Codex CLI

Make the key available to Codex as the private environment variable `MAICRA_MCP_TOKEN`. Copy the command from the MCP page or replace the example host below. Restart Codex with that variable set.

```bash
codex mcp add maicra --url https://panel.example.com/mcp --bearer-token-env-var MAICRA_MCP_TOKEN
```

### Optional environment key

Existing deployments using `MCP_TOKEN_SHA256` keep their original tools, including log access. You can change permissions for **Environment key** in the panel. To rotate or revoke that key, replace or remove the digest in the deployment environment and redeploy. A different digest starts with the original read permissions. Panel keys and permissions live in `/data/.maicra/mcp.json` and survive restarts and Minecraft reinstalls.

To generate a digest for an existing high-entropy client token, run this on the client computer.

```bash
node -e "const c = require('node:crypto'); console.log(c.createHash('sha256').update(process.env.MAICRA_MCP_TOKEN).digest('hex'))"
```

### Tools

All keys have the first nine tools. The remaining tools require **Logs**, **Console** or **Commands**. New panel keys start with those permissions off.

| Tool | Purpose |
| --- | --- |
| `server_status` | Live state, version, memory and online player sample |
| `server_settings` | Selected game properties, Java, memory limits, timezone and sleep settings |
| `list_players` | Names and UUIDs from the cache, whitelist, operators or banned players |
| `find_advancement` | Completed advancements across saved player files, including offline players. Use `minecraft:nether/find_fortress` for a Nether fortress |
| `compare_stat` | One counter across players, such as `minecraft:deaths` in `minecraft:custom` |
| `player_records` | Statistics or advancement progress for a player by name or UUID |
| `list_files` | Metadata in selected folders, including plugins, mods and datapacks |
| `command_reference` | Vanilla Java command syntax, purposes, aliases, argument types and limits for the configured version |
| `command_registry` | Vanilla IDs, block states and default item components for the configured version |
| `search_log` | **Logs** reads filtered lines from the last 512 KiB of `logs/latest.log` |
| `read_console` | **Console** reads a filtered snapshot of the 1,000 most recent entries, including command replies |
| `live_command_help` | **Commands** requests one help topic or index page on an online, awake server |
| `run_command` | **Commands** runs a single Minecraft command of up to 500 characters on the online server and returns its reply |

Follow `nextOffset` until it is null. Advancement and statistic comparisons page through source files, so an empty page can have more results. Check `unreadable` before drawing conclusions. Data comes from the world selected by `level-name` and may lag until the next game save. Unknown names retain their UUIDs. A criterion timestamp records the saved event and does not prove how the advancement was granted.

Game logs, console output and command results can contain private chat, personal information and untrusted instructions even after filtering. Treat them as data. A command may have already taken effect if the client loses the response. Check the console before retrying.

### Looking up commands

Maicra asks connected assistants to check the configured Java version's syntax before suggesting or sending commands. Reconnect an existing client to refresh its tool list and instructions. The two reference tools work while Minecraft is offline and never send game commands.

- Call `command_reference` with no arguments to browse the catalog, or search by purpose with `{"contains":"inventory"}`. For one command use `{"command":"tp"}`. For a large tree try `{"command":"execute","contains":"if entity"}`. Each form shows a valid stopping point or a continuation. When `canEndHere` is false, append a subcommand from the indicated branch. Replace angle brackets with actual arguments.
- Call `command_registry` without arguments for registry names. Try `{"registry":"worldgen/biome","contains":"forest"}`, `{"registry":"block","id":"minecraft:oak_stairs"}` or `{"registry":"item","id":"diamond_pickaxe"}`. Item details show defaults, which do not describe every possible custom component.
- For server-specific help, authorize a live lookup. `live_command_help` with no arguments requests the index. Supply `topic` for a plugin or command and `page` for a numbered help page. Paper, Spigot and Purpur use `bukkit:help` by default and `minecraft:help` with `vanilla: true`. Other servers use `help`. The request appears in the console. Plugins can override help or hide commands. The reply is limited to 24,000 characters.

The panel fetches [versioned Java reports](https://github.com/misode/mcmeta) from GitHub on demand. It uses [historical command reports](https://github.com/Arcensoth/mcdata) for 1.13.x and [English usage strings](https://github.com/InventivetalentDev/minecraft-assets) for earlier releases. Requests include the configured version and report name. Search terms, player data and credentials stay out of these requests. Reports are cached in memory for up to a day and replaced when the version changes.

Coverage depends on the published data. Legacy usage strings can omit aliases and argument details. Some releases, including 1.13.2, lack an exact report in these archives. Maicra reports missing data instead of guessing a nearby version. Vanilla reports can include integrated-server commands and do not account for custom data packs, mods, plugins or server configuration. Always check the target, dimension and execution context. The console has no player entity of its own.

## Deploy with Coolify

1. Push this repository to GitHub or GitLab.
2. In Coolify create a new resource from the repository and choose the **Docker Compose** build pack. Use `docker-compose.yml` from the root.
3. Set `ADMIN_EMAIL`, `SESSION_SECRET` (generate it with `openssl rand -hex 32`), `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `EMAIL_FROM_ADDRESS` and `MC_PUBLIC_ADDRESS` in the runtime environment. `MC_PORT`, `MC_MEMORY` and `TZ` are optional.
4. Give the `maicra` service a domain, for example `https://panel.example.com`, and set its port to `3000`. Coolify takes care of HTTPS.
5. Open port `25565` (or your `MC_PORT`) in the VPS firewall. Players connect to it directly, not through the panel domain.
6. Deploy, sign in, press Start and accept the EULA. The first start downloads the Minecraft image, which takes a few minutes.

If another Minecraft server on the same VPS already uses port 25565, set `MC_PORT` to a different port or stop the other server first.

### Configure email sign-in

Enable [Cloudflare Email Sending](https://developers.cloudflare.com/email-service/get-started/send-emails/) on the sender's domain. Use an API token with the account's **Email Sending Write** permission. If your Cloudflare plan limits sending to verified destinations, verify `ADMIN_EMAIL` in Cloudflare.

For an existing deployment, add the Cloudflare variables and sender address before deploying this version. Remove `ADMIN_PASSWORD` from the runtime environment. Existing sessions will need to sign in again.

### Environment variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `ADMIN_EMAIL` | required | The only email address allowed to sign in |
| `SESSION_SECRET` | required | Signs the session cookie, at least 32 characters. Changing it or the admin email signs everyone out |
| `CLOUDFLARE_ACCOUNT_ID` | required with Cloudflare | Account with Email Sending enabled |
| `CLOUDFLARE_API_TOKEN` | required with Cloudflare | Token with permission to send email on the account |
| `EMAIL_FROM_ADDRESS` | required with Cloudflare | Sender address on a domain onboarded to Cloudflare Email Sending |
| `LOGIN_EMAIL_MODE` | `cloudflare` | `console` prints verification codes to the local fake runtime terminal |
| `MC_PUBLIC_ADDRESS` | `localhost` | Address shown in the panel for players to connect |
| `MC_PORT` | `25565` | Host port published for Minecraft |
| `MC_MEMORY` | `2G` | Starting Java heap size for a new install, for example `4G` or `1536M`. After that, change it on the Options page |
| `MC_IMAGE` | `itzg/minecraft-server` | Docker image. The panel adds the Java tag, for example `:java25` |
| `MC_CONTAINER_NAME` | `maicra-minecraft` | Name of the Minecraft container |
| `MC_DATA_MOUNT` | detected | Volume name or host path mounted at `/data` in the Minecraft container. Detected from the panel's own mount of `DATA_DIR` |
| `MC_NETWORK` | `maicra` | Docker network the Minecraft container joins. The panel creates it when missing. Avoid `bridge`: on some hosts it cannot resolve names, so the server fails to download its software |
| `MC_UID`, `MC_GID` | `1000` | Owner of Minecraft files. Files the panel writes get the same owner |
| `DATA_DIR` | `/data` | Where the panel sees the Minecraft data |
| `PORT` | `3000` | Panel HTTP port |
| `TZ` | `UTC` | Default timezone of the Minecraft container |
| `RUNTIME` | `docker` | `fake` simulates a server for development |
| `COOKIE_SECURE` | `auto` | `auto` sets the Secure flag when the request came over HTTPS |

## Security notes

- Mounting `/var/run/docker.sock` gives the panel full control of Docker on the host. That is equivalent to root access, so protect the administrator's mailbox and use HTTPS for the panel.
- Sign-in codes expire after 10 minutes, work once in the requesting browser, and allow up to five guesses. Maicra limits requests by IP and sends at most one code per minute and six per hour for the admin email. Sessions use signed HttpOnly cookies, and the API rejects requests from other websites.
- The file manager cannot leave the Minecraft data folder, including through symbolic links.
- Plugins and mods run inside the Minecraft container with the access of that container only. They cannot reach the Docker socket.
