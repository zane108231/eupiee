const { SlashCommandBuilder, MessageFlags } = require("discord.js");
const playCommand = require("./play");
const {
    addPlaybackSlashOptions,
    readPlaybackArguments,
} = require("../utils/playbackOptions");

const RADIO_OPTIONS = ["location", "country", "random"];

function getStationStreamUrl(station) {
    const streamUrl = station?.url_resolved || station?.url;
    if (typeof streamUrl !== "string") return null;
    try {
        const url = new URL(streamUrl);
        return ["http:", "https:"].includes(url.protocol) ? url.href : null;
    } catch {
        return null;
    }
}

function rankStations(stations, name) {
    const query = String(name || "").trim().toLowerCase();
    return [...stations].sort((a, b) => {
        const aName = String(a.name || "").toLowerCase();
        const bName = String(b.name || "").toLowerCase();
        const score = (value) =>
            !query ? 0 : value === query ? 3 : value.startsWith(query) ? 2 : value.includes(query) ? 1 : 0;
        const scoreDifference = score(bName) - score(aName);
        return scoreDifference || (Number(b.clickcount) || 0) - (Number(a.clickcount) || 0);
    });
}

async function searchStations({ name, location, country }) {
    const params = new URLSearchParams({
        limit: "100",
        hidebroken: "true",
        order: "clickcount",
        reverse: "true",
    });
    if (name) params.set("name", name);
    if (location) params.set("state", location);
    if (country) params.set("country", country);

    const response = await fetch(
        `https://de1.api.radio-browser.info/json/stations/search?${params}`,
        {
            headers: { "User-Agent": "euphire-music-bot/1.0" },
            signal: AbortSignal.timeout(10000),
        }
    );
    if (!response.ok) {
        throw new Error(`Radio station search failed with HTTP ${response.status}.`);
    }
    const stations = await response.json();
    if (!Array.isArray(stations)) {
        throw new Error("The radio station service returned an invalid response.");
    }
    return stations.filter((station) => getStationStreamUrl(station));
}

module.exports = {
    data: addPlaybackSlashOptions(
        new SlashCommandBuilder()
            .setName("radio")
            .setDescription("Search and play from a radio station")
            .addStringOption((option) =>
                option
                    .setName("query")
                    .setDescription("Station name")
                    .setRequired(false)
            ),
        RADIO_OPTIONS
    ),

    async execute(interaction, client) {
        const parsed = readPlaybackArguments(
            interaction,
            RADIO_OPTIONS
        );
        if (parsed.error) {
            return interaction.reply({
                content: parsed.error,
                flags: MessageFlags.Ephemeral,
            });
        }

        let name = parsed.query;
        let location =
            typeof parsed.options.location === "string"
                ? parsed.options.location
                : null;
        let country =
            typeof parsed.options.country === "string"
                ? parsed.options.country
                : null;

        if (parsed.options.location === true && !location && name) {
            location = name;
            name = "";
        }
        if (parsed.options.country === true && !country && name) {
            country = name;
            name = "";
        }
        if (!name && !location && !country) {
            return interaction.reply({
                content: "Provide a station name, `--location=<place>`, or `--country=<country>`.",
                flags: MessageFlags.Ephemeral,
            });
        }

        let stations;
        try {
            stations = await searchStations({ name, location, country });
        } catch (error) {
            console.error("[euphire] Radio station search failed:", error);
            return interaction.reply({
                content: "Radio station search is temporarily unavailable. Please try again later.",
                flags: MessageFlags.Ephemeral,
            });
        }
        if (!stations.length) {
            return interaction.reply({
                content: "No radio stations matched those filters.",
                flags: MessageFlags.Ephemeral,
            });
        }

        const rankedStations = rankStations(stations, name);
        const station = parsed.options.random
            ? rankedStations[Math.floor(Math.random() * rankedStations.length)]
            : rankedStations[0];
        interaction.queryOverride = getStationStreamUrl(station);
        try {
            return await playCommand.execute(interaction, client);
        } finally {
            delete interaction.queryOverride;
        }
    },
};
