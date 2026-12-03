# ![euphire Cover](/.github/assets/M_Banner.png)

[![Invite euphire](https://img.shields.io/badge/-Invite%20euphire-111110?logo=data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCI+PHBhdGggZD0iTTIgMTZjNC04IDQgMiAxMCAwczQtMTAgMTAtNiIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjRkFDQzE1IiBzdHJva2Utd2lkdGg9IjMiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCIvPjwvc3ZnPg==&logoColor=white&style=flat-square&logoWidth=20)](https://discord.com/oauth2/authorize?client_id=1502977716196999309)
[![Support Server](https://img.shields.io/badge/-Support%20Server-%235865F2?logo=discord&logoColor=white&style=flat-square&logoWidth=20)](https://discord.gg/mCCyM8Msxm)

## euphire

euphire is a Discord music bot with queue management, multi-guild Lavalink support, and automatic failover. It is easy to self-host with Docker, or [click here to invite the bot](https://discord.com/oauth2/authorize?client_id=1502977716196999309) and start using it today with no hosting or setup required.

## Features & Commands

- Standard music playback with multi-guild Lavalink support
- Automatic Lavalink backup failover, with active players moved back to the primary node when it reconnects
- Lavalink connection changes are logged to `STATUS_WEBHOOK_URL`; set `LAVALINK_BACKUP_PASSWORD` in the deployment environment to override the backup node's default credential
- Supports queue management, shuffle, seek, volume, loop, and now playing
- `/play` (or `e!p <YouTube URL>`) accepts YouTube video URLs, including `youtube.com` and `youtu.be` links. Last.fm track pages are information pages, not playable audio sources.
- Built-in commands for help, bot stats, and track information
- Server-local Euphie model milestone after 100 hours of active listening (`/modelstats`, `/modelchannel`, and `/setmodel`; bot-owner only); `/botprofile copy` and `/botprofile reset` manage the server-specific profile, the current model can upload an avatar with `/modelprofile`, and the developer can configure profiles with `/developerprofile`
- Developer-only `/waitingroom set`, `/waitingroom enable`, `/waitingroom disable`, and `/waitingroom status` manage a per-server text-channel status board showing which Euphie instances are in use and their session DJs. The board uses plain-text names without user mentions; idle bots no longer join a standby voice channel.

## Docker Deployment (Recommended)

This repository includes Docker support for simple deployment.

1. Copy `.env.example` to `.env` and fill in your `BOT_TOKEN` and `CLIENT_ID`.
   The four existing bot tokens (`BOT_1_TOKEN` through `BOT_3_TOKEN`) are also required.
   To enable the two additional bots, add `BOT_4_TOKEN` and `BOT_5_TOKEN`; either can
   be left unset to keep that bot disabled. Invite each enabled bot to the server.
2. Start the bot:
   ```bash
   docker compose up --build -d
   ```
3. Stop the bot:
   ```bash
   docker compose down
   ```

If startup fails, use:
```bash
docker compose logs -f euphire
```

## Manual Installation Steps

### Prerequisites

- Node.js 18 or newer
- A Lavalink server (required by `config.js`)
- Discord bot application with proper intents and `BOT_TOKEN`/`CLIENT_ID`

1. Clone the repository:
   ```bash
   git clone https://github.com/codebymitch/euphire.git
   cd euphire
   ```
2. Install dependencies:
   ```bash
   npm install
   ```
3. Copy `.env.example` to `.env` and fill in `BOT_TOKEN`, `BOT_1_TOKEN` through
   `BOT_3_TOKEN`, and `CLIENT_ID`. To enable the optional fifth and sixth bots,
   also set `BOT_4_TOKEN` and `BOT_5_TOKEN`.
4. Copy `config.example.js` to `config.js` and configure your Lavalink server details.
   - Update `host`, `port`, `password`, and `secure` in `config.js`.
   - Ensure your Lavalink server is running and reachable.

`e!playlistsearch` accepts a Spotify playlist URL or a playlist name. The bot uses Lavalink to resolve playlist tracks and searches YouTube for playable audio. Playlist-name search requires the companion `spotify-api` service: start it with `node spotify-api/server.js` (port `8080` by default), or set `SPOTIFY_API_URL` to the service's base URL.

The `e!lyrics` command searches Genius. Add a Genius API access token to `.env` so search continues to work when Genius blocks unauthenticated requests:

```env
GENIUS_API_KEY=your_genius_access_token
```

Create a token from [Genius API Clients](https://genius.com/api-clients). Keep it private and restart the bot after adding it.

5. Start the bot:
   ```bash
   npm start
   ```

## Documentation

- [Trademarks](TRADEMARKS.md)
- [Terms of Service](TermsOfService.md)
- [Privacy Policy](PrivacyPolicy.md)

Open an issue or drop into the support server for help.

## License

euphire is released under the Apache License. See [LICENSE](LICENSE) for details.

## Thank You

Thank you for choosing euphire for your Discord server! We're constantly working to improve and add new features based on community feedback.

*Last updated: May 2026*
