<p align="center">
  <img src="apps/web/src/assets/logo/logo.png" alt="Zebby" width="96" />
</p>

<h1 align="center">Zebby</h1>

<p align="center">Bring several large language models to the same table, with a human moderating the discussion, jumping in, and stopping it at any time.</p>

<p align="center">
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-Apache--2.0-blue.svg"></a>
  <img alt="Version" src="https://img.shields.io/badge/version-0.6.2-green.svg">
</p>

<p align="center">
  English | <a href="README.md">简体中文</a>
</p>

<p align="center">If this project is useful to you, please consider giving it a <a href="https://github.com/XingTuLink/Zebby">Star</a>.</p>

## What is Zebby

Zebby is a ready-to-use **multi-model review room**. You create a room, bring different models (personas) to the table, and they speak on the same material, challenge each other, and answer follow-up questions. As the moderator, you can interject, stop a response, or ask the room to converge — and the discussion is turned into decision cards and meeting minutes.

It fits scenarios where you need several perspectives to poke holes in the same proposal — technical design reviews, product decisions, cross-checking documents — and it also works as a local-first AI workbench: document parsing and retrieval, workspace file access, scheduled tasks, and speech input/output all happen in the same room.

Humans belong in the room too. Send one invite link and a teammate, a client, or an outside reviewer can join the same table — sharing the same timeline, the same workspace, and the same personas on seat. Zebby does not just augment one person; it wires the whole table into one context.

## Features

- **Multiple models at one table**: several personas speak in parallel in one room, with chit-chat isolation and three collaboration modes: `auto`, `debate`, and `split`.
- **Humans and personas side by side**: one invite link brings a teammate into the same room with full shared context, workspace files, and every persona on seat; humans can @-mention, interject, and revoke a seat, while personas pick up the thread and keep it moving.
- **Human moderation**: interject, call on a persona, or stop the room at any time; meetings produce decision cards and minutes exportable to Markdown, PDF, and DOCX.
- **Model configuration center**: manage LLM, ASR, TTS, image, and video configurations in one place; 20+ provider presets auto-fill the endpoint and protocol, with dynamic model discovery, provider icons, and encrypted API keys.
- **Documents and retrieval**: uploaded documents are parsed, chunked, and embedded so personas can cite the source; the room workspace supports file-tree management, in-place preview and editing, and AI-written documents saved after confirmation.
- **Skills**: describe "how to do something" in a `SKILL.md`, injected either always or on demand; skills can be imported, archived, and bound to personas.
- **MCP and tool calling**: connect MCP servers with native function calling first and text-fence fallback; command execution and file operations are constrained by room switches and permissions.
- **Sandbox and rich text**: code runs in a restricted sandbox with command and write boundaries enforced by room permissions; messages natively render Markdown tables, Mermaid diagrams, charts, and sandboxed HTML previews.
- **Scheduled tasks**: run tasks in a room on a cron schedule, with configurable executor, review mode, catch-up policy, and output requirements; reports are saved and shown in the room.
- **Cost governance**: room budgets, prompt-cache hit tracking, and a cost dashboard make token usage and spend visible and controllable.
- **Speech and interaction**: pluggable speech-to-text and text-to-speech, plus light-hearted interactions such as throwing tomatoes.
- **Administration and isolation**: accounts, a department tree (drag to reorder, add child departments), roles, room visibility, invite links, and room passwords, all managed in the admin console.
- **Three delivery forms**: Windows installer, Windows portable package, and Docker for private deployment.

See [FEATURES.md](FEATURES.md) for the complete feature guide and more screenshots (currently in Chinese).

## Screenshots

| Room | Meeting mode and decision card |
|---|---|
| ![Room](assets/screenshots/workspace.png) | ![Meeting mode and decision card](assets/screenshots/meeting-decision-card.png) |

| Model configuration | Skills |
|---|---|
| ![Model configuration](assets/screenshots/model-config.png) | ![Skills](assets/screenshots/skills.png) |

More screenshots (persona creation, external connectors, scheduled tasks, cost dashboard, account management, themes, interactions) are in [FEATURES.md](FEATURES.md).

## Delivery forms

| Form | Use case | Artifact |
|---|---|---|
| Windows installer | Personal computer, double-click to install | `Zebby_<version>_x64-setup.exe` |
| Windows portable package | Unzip and run, no registry writes | `zebby-windows-x64.zip` |
| Docker | Private Linux server deployment | `Dockerfile` / `docker-compose.yml` in this repository |

Installers and portable packages are available on the [releases page](https://github.com/XingTuLink/Zebby/releases); Docker deployment is described below.

Desktop data is stored in `%APPDATA%\com.zebby.desktop`. Upgrading or reinstalling only replaces program files; existing rooms, messages, and workspace files are preserved.

## Docker quick start

Prerequisites: Docker Engine 24+ (with Compose v2), `linux/amd64`.

```bash
cp .env.example .env                 # edit if you need a different port or timezone
docker compose up -d --build         # build the image and start
```

Open `http://<server>:45321` and complete the first-run administrator setup, then create a room.

Common commands:

```bash
docker compose ps                    # status; healthy means the service is up
docker compose logs -f zebby         # follow logs
docker compose restart               # restart
docker compose down                  # stop and remove the container (the data volume is kept)
```

Configurable `.env` values: `ZEBBY_HOST_PORT` (host port, default 45321), `ZEBBY_BIND` (default `0.0.0.0`, reachable on the LAN; use `127.0.0.1` for local-only access), `TZ`, and `ZEBBY_COOKIE_SECURE`.

## Data and backup

All persistent data lives in the named volume `zebby-data` under `/data`:

| Path | Contents |
|---|---|
| `/data/meet.db` | Main SQLite database (accounts, rooms, messages, configuration) |
| `/data/config/master.key` | Master key used to encrypt model API keys |
| `/data/files` | Avatars and room documents |
| `/data/backups` | Full-database backups created before migrations |

**Back up `master.key` together with the database.** The database alone cannot decrypt stored API keys.

Backup (stop the service first so WAL is merged):

```bash
docker compose stop zebby
docker run --rm -v zebby-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/zebby-data-$(date +%F).tar.gz -C /data .
docker compose start zebby
```

Restore (the target volume must be empty):

```bash
docker compose down
docker volume rm zebby_zebby-data        # confirm the actual name with docker volume ls
docker volume create zebby_zebby-data
docker run --rm -v zebby_zebby-data:/data -v "$PWD":/backup alpine \
  sh -c "tar xzf /backup/zebby-data-<date>.tar.gz -C /data && chown -R 10001:10001 /data"
docker compose up -d
```

The default volume name is `zebby_zebby-data` (the Compose project name is the directory name in lowercase). After restoring, ownership must be changed back to `10001:10001`, otherwise the container user cannot write to it.

## Upgrade

Docker:

1. Back up the data as described above;
2. Pull the new code and update `ZEBBY_VERSION` in `.env`;
3. Run `docker compose up -d --build`.

Desktop: run the new installer over the existing installation; data in the user directory is unaffected.

Database migrations run automatically on startup, and a full database copy is written to `/data/backups` first. Migrations are forward-only; rolling back requires both the old data snapshot and the old image.

## HTTPS (optional)

With a domain pointing to the host:

```bash
# set ZEBBY_DOMAIN and ZEBBY_COOKIE_SECURE=1 in .env
docker compose -f docker-compose.yml -f deploy/docker-compose.https.yml up -d
```

Caddy obtains and renews certificates automatically and proxies WebSocket traffic. The reverse proxy binds Zebby to the host loopback so external traffic only enters through ports 80/443.

For a LAN without a domain, edit `deploy/Caddyfile` to use the commented `tls internal` option; browsers must trust Caddy's self-signed root certificate.

## Offline delivery

Export the image on a machine with network access:

```bash
docker save zebby:0.6.2 -o zebby-0.6.2.tar
```

Copy it to the target server, load it, and start without rebuilding:

```bash
docker load -i zebby-0.6.2.tar
docker compose up -d --no-build
```

## Notes

- SQLite is single-instance: run exactly one replica, do not use `--scale`, and do not place the data volume on NFS/SMB.
- The desktop and portable builds listen on `0.0.0.0` by default so phones can scan and join a room; set `ZEBBY_HOST=127.0.0.1` for local-only access. When opening it to the LAN for the first time, allow the program in Windows Firewall, otherwise other devices cannot connect.
- Stopping the container interrupts in-flight streaming; the 30-second stop grace period is used to finish up.
- Only the `linux/amd64` image is published by default.
- When exposing the service to the internet, add the HTTPS override and only open ports 80/443.

## Local development

Prerequisites: Node.js 24+, pnpm 12+, Bun 1.4+.

```bash
pnpm install
pnpm dev:server      # backend, default http://127.0.0.1:45321
pnpm dev:web         # frontend, default http://127.0.0.1:5173
pnpm dev:desktop     # build the sidecar and launch the desktop shell
pnpm typecheck       # TypeScript typecheck across the monorepo
pnpm test            # unit and API tests
```

### Build the Windows installer

The desktop app uses Tauri 2; Rust (MSVC toolchain) is required:

```bash
pnpm build:desktop
```

The artifact is `apps/desktop/src-tauri/target/release/bundle/nsis/Zebby_<version>_x64-setup.exe`; double-click it to start the installer. The installer bundles the server sidecar and frontend assets and requires the system WebView2 runtime (usually present on Windows 10/11; the installer prompts if missing).

### Build the Windows portable package

```bash
pnpm build              # build the frontend
bun run build:exe:win   # compile the single-file server into release/
```

`release/` will contain `zebby-server.exe`, `web/dist/`, `migrations/`, and `start-zebby.cmd`. Zip the whole `release/` directory as `zebby-windows-x64.zip` to get the portable package. Unzip it and double-click `start-zebby.cmd`; a `data/` directory is created next to it on first run.

## Security

- Model API keys are encrypted with a master key and redacted from logs, proposals, and tool records;
- Run Zebby on a trusted network. When exposing it, use an HTTPS reverse proxy and set `ZEBBY_COOKIE_SECURE=1`;
- Please do not report vulnerabilities in public issues. See [SECURITY.md](SECURITY.md).

## Contributing

Issues and pull requests are welcome. Before submitting code, make sure the following pass:

```bash
pnpm typecheck
pnpm test
```

Keep changes focused and explain the motivation and impact in the PR description. For larger features or behavior changes, please open an issue first. See [CONTRIBUTING.md](CONTRIBUTING.md) for details.

## Support the project

If Zebby helps you, please consider giving it a Star on GitHub: [XingTuLink/Zebby](https://github.com/XingTuLink/Zebby).

## License

This project is released under the [Apache License 2.0](LICENSE). Contributions are licensed under the same terms.

## Acknowledgements

- Persona avatars (`apps/web/src/assets/avatars/`) were generated with the avatar generation capability provided by the open-source project [ipaslogo.com](https://ipaslogo.com/); the Zebby brand zebra logo (`apps/web/src/assets/logo/`) is an original asset of this project.
- Model provider icons come from the brand icon sets collected by [react-icons](https://github.com/react-icons/react-icons), under their respective licenses; providers not covered by the icon sets use a brand-colored letter avatar.
- Sound effects (`apps/web/public/sounds/`) were synthesized by the project author with Python scripts and are released with this project under Apache-2.0.
- Fonts: the repository does not include font files. PDF export uses Chinese fonts provided by the runtime (system fonts on Windows/macOS, or WenQuanYi/Noto on Linux); the Docker image can optionally install `fonts-wqy-microhei`. KaTeX fonts used for formula rendering ship with the `katex` dependency under its own license (MIT).
- Thanks to all authors of third-party open-source dependencies.
