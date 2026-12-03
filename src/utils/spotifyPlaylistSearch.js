const { Track } = require("riffy/build/structures/Track");

const SPOTIFY_OEMBED_URL = "https://open.spotify.com/oembed";
const SPOTIFY_API_URL = String(
    process.env.SPOTIFY_API_URL || "http://localhost:8080"
).replace(/\/+$/, "");

async function readJsonResponse(response, operation) {
    let body;
    try {
        body = await response.json();
    } catch (error) {
        throw new Error(`Spotify ${operation} returned invalid JSON.`, {
            cause: error,
        });
    }

    if (!response.ok) {
        throw new Error(
            `Spotify ${operation} failed with HTTP ${response.status}.`
        );
    }
    return body;
}

function getSpotifyPlaylistId(value) {
    try {
        const url = new URL(value);
        if (
            !["open.spotify.com", "www.open.spotify.com"].includes(
                url.hostname
            )
        ) {
            return null;
        }
        const segments = url.pathname.split("/").filter(Boolean);
        if (/^intl-[a-z]{2}(?:-[a-z]{2})?$/i.test(segments[0] || "")) {
            segments.shift();
        }
        return segments[0] === "playlist" &&
            /^[a-z0-9]+$/i.test(segments[1] || "")
            ? segments[1]
            : null;
    } catch {
        return null;
    }
}

async function getSpotifyPlaylistMetadata(playlistUrl) {
    const playlistId = getSpotifyPlaylistId(playlistUrl);
    if (!playlistId) return null;

    const canonicalUrl = `https://open.spotify.com/playlist/${playlistId}`;
    const response = await fetch(
        `${SPOTIFY_OEMBED_URL}?${new URLSearchParams({ url: canonicalUrl })}`,
        { signal: AbortSignal.timeout(10000) }
    );
    const oembed = await readJsonResponse(response, "playlist oEmbed lookup");
    const thumbnailUrl = oembed.thumbnail_url;

    return {
        id: playlistId,
        name: oembed.title || null,
        url: canonicalUrl,
        artworkUrl:
            typeof thumbnailUrl === "string" &&
            /^https:\/\//i.test(thumbnailUrl)
                ? thumbnailUrl
                : null,
        trackCount: 0,
    };
}

async function searchSpotifyPlaylists(query, limit = 50) {
    const trimmedQuery = String(query || "").trim();
    if (!trimmedQuery) return [];

    const url = new URL(`${SPOTIFY_API_URL}/api/search`);
    url.searchParams.set("query", trimmedQuery);
    url.searchParams.set("type", "playlist");
    url.searchParams.set("limit", String(limit));

    const response = await fetch(url, {
        signal: AbortSignal.timeout(10000),
    });
    const body = await readJsonResponse(response, "playlist search");
    if (!Array.isArray(body.playlists)) {
        throw new Error("Spotify playlist search returned an invalid response.");
    }

    return body.playlists.filter(
        (playlist) =>
            playlist &&
            typeof playlist.name === "string" &&
            typeof playlist.url === "string"
    );
}

async function getSpotifyPlaylistTracks(playlistUrl) {
    if (!getSpotifyPlaylistId(playlistUrl)) {
        throw new Error("Provide a valid Spotify playlist URL.");
    }

    const url = new URL(`${SPOTIFY_API_URL}/api/playlist`);
    url.searchParams.set("url", playlistUrl);
    const response = await fetch(url, {
        signal: AbortSignal.timeout(15000),
    });
    const body = await readJsonResponse(response, "playlist lookup");
    if (!Array.isArray(body.tracks)) {
        throw new Error("Spotify playlist lookup returned an invalid response.");
    }
    return body.tracks;
}

async function getSpotifyPlaylistPageTracks(
    riffy,
    requester,
    playlistUrl,
    page,
    pageSize = 100
) {
    const pageNumber = Number(page);
    if (!Number.isInteger(pageNumber) || pageNumber < 1) {
        throw new Error("Playlist page must be a positive whole number.");
    }

    const tracks = await getSpotifyPlaylistTracks(playlistUrl);
    const pageTracks = tracks.slice(
        (pageNumber - 1) * pageSize,
        pageNumber * pageSize
    );
    if (!pageTracks.length) return [];

    const nodes = [...(riffy.nodeMap?.values?.() || [])];
    const node =
        riffy.leastUsedNodes?.[0] ||
        nodes.find((candidate) => candidate.connected) ||
        nodes[0];
    if (!node) {
        throw new Error("No Lavalink node is available to load this playlist page.");
    }

    return pageTracks.map((item) => {
        const title = item.title || "Unknown track";
        const author = item.author || "Unknown artist";
        const uri = item.uri || null;
        const identifier =
            item.identifier ||
            (typeof uri === "string" ? uri.split(":").pop() : null);
        const rawData = {
            encoded: "",
            info: {
                identifier,
                isSeekable: true,
                author,
                length: Number(item.duration || item.length) || 0,
                isStream: false,
                title,
                uri,
                sourceName: "spotify",
                isrc: item.isrc || null,
                thumbnail: item.artworkUrl || null,
            },
            pluginInfo: {},
        };
        const track = new Track(rawData, requester, node);
        track.info.spotifyTitle = title;
        track.info.spotifyArtist = author;
        track.info.spotifyUrl = uri;
        track.info.spotifyArtworkUrl = item.artworkUrl || null;
        track.info.artworkUrl = item.artworkUrl || null;
        return track;
    });
}

module.exports = {
    getSpotifyPlaylistTracks,
    getSpotifyPlaylistId,
    getSpotifyPlaylistPageTracks,
    getSpotifyPlaylistMetadata,
    searchSpotifyPlaylists,
};
