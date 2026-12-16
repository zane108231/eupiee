require("dotenv").config({
    path: require("path").resolve(__dirname, "../.env"),
});

const http = require("http");
const {
    Client,
    Events,
    GatewayIntentBits,
    GatewayDispatchEvents,
} = require("discord.js");
const { Riffy } = require("riffy");
const fs = require("fs");
const path = require("path");
const config = require("../config");

const { loadCommands } = require("./handlers/commandHandler");
const { setupPlayerHandler } = require("./handlers/playerHandler");
const { patchRiffyResolve } = require("./utils/search");
const { installLavalinkEndTimeSupport } = require("./utils/lavalinkEndTime");
const coordinator = require("./utils/mongoCoordinator");
const {
    connectToMongoDB,
    disconnectFromMongoDB,
} = require("./utils/database");

installLavalinkEndTimeSupport();

// ======================================================
// HTTP SERVER - NO EXPRESS REQUIRED
// ======================================================

const PORT = Number(process.env.PORT) || 3000;

const server = http.createServer((req, res) => {
    // Allow uptime monitors and browsers to access the bot.
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");

    if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { Allow: "GET, HEAD" });
        return res.end(
            req.method === "HEAD"
                ? undefined
                : JSON.stringify({ error: "Method not allowed" })
        );
    }

    if (req.url === "/" || req.url === "/health") {
        const clients =
            typeof coordinator.getAllClients === "function"
                ? coordinator.getAllClients()
                : [];

        const bots = clients.map((client) => ({
            id: client.botId || "unknown",
            connected: client.isReady(),
        }));

        const response = JSON.stringify({
            status: "online",
            service: "Euphie Music Bot",
            uptime: Math.floor(process.uptime()),
            timestamp: new Date().toISOString(),
            bots,
        });

        res.writeHead(200);
        return res.end(req.method === "HEAD" ? undefined : response);
    }

    res.writeHead(404);
    return res.end(
        req.method === "HEAD"
            ? undefined
            : JSON.stringify({ error: "Not found" })
    );
});

server.on("error", (error) => {
    console.error("[euphire] HTTP server error:", error);
});

server.listen(PORT, "0.0.0.0", () => {
    console.log(`[euphire] HTTP server listening on port ${PORT}`);
    console.log("[euphire] Health check: /health");
});

let shuttingDown = false;
async function waitForPendingPlaybackTasks(clients, timeoutMs = 30000) {
    const deadline = Date.now() + timeoutMs;

    while (true) {
        const pending = clients.flatMap((client) => [
            ...(client._pendingCommandExecutions || []),
            ...(client._pendingPlaybackTasks || []),
        ]);
        if (pending.length === 0) return true;

        const remainingMs = deadline - Date.now();
        if (remainingMs <= 0) return false;

        let timeout;
        const completed = await Promise.race([
            Promise.allSettled(pending).then(() => true),
            new Promise((resolve) => {
                timeout = setTimeout(() => resolve(false), remainingMs);
            }),
        ]);
        clearTimeout(timeout);
        if (!completed) return false;
    }
}

async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[euphire] ${signal} received; saving playback sessions before shutdown`);

    const clients = coordinator.getAllClients();
    const tasksCompleted = await waitForPendingPlaybackTasks(clients);
    if (!tasksCompleted) {
        console.warn(
            "[euphire] Playback tasks did not finish within 30 seconds; saving the currently available session state"
        );
    }

    let checkpointFailed = false;
    try {
        await require("./utils/playbackRecovery").checkpointAllClients(
            clients
        );
        console.log("[euphire] Playback sessions saved successfully");
    } catch (error) {
        checkpointFailed = true;
        console.error("[euphire] Failed to save playback sessions during shutdown:", error);
    }

    const { markIntentionalDisconnect } = require("./utils/playback");
    for (const client of clients) {
        for (const player of client.riffy?.players?.values?.() || []) {
            markIntentionalDisconnect(player);
        }
        client.destroy();
    }
    server.close();

    try {
        await require("./utils/mongoStats").flushStatsOutbox();
    } catch (error) {
        checkpointFailed = true;
        console.error("[euphire] Failed to flush stats outbox during shutdown:", error);
    }

    try {
        await disconnectFromMongoDB();
    } catch (error) {
        checkpointFailed = true;
        console.error("[euphire] Failed to disconnect from MongoDB during shutdown:", error);
    }

    process.exit(checkpointFailed ? 1 : signal === "SIGINT" ? 130 : 143);
}

process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));

// ======================================================
// CREATE DISCORD BOT INSTANCE
// ======================================================

function createBotInstance(token, botId) {
    const client = new Client({
        intents: [
            GatewayIntentBits.Guilds,
            GatewayIntentBits.GuildMessages,
            GatewayIntentBits.GuildVoiceStates,
            GatewayIntentBits.MessageContent,
        ],
    });

    client.botId = botId;

    const primaryNodeName = config.node.name || config.node.host;
    client.riffy = new Riffy(client, [config.node], {
        send: (payload) => {
            const guildId = payload?.d?.guild_id;
            if (!guildId) return;

            const guild = client.guilds.cache.get(guildId);
            if (guild) {
                guild.shard.send(payload);
            }
        },
        defaultSearchPlatform: config.defaultSearchPlatform || "spsearch",
        restVersion: config.restVersion || "v4",
        bypassChecks: {
            nodeFetchInfo: true,
        },
        reconnectTimeout: 5000,
        reconnectTries: Number.POSITIVE_INFINITY,
        migrateOnDisconnect: true,
        migrateOnFailure: true,
        migrationStrategyFn: (player, availableNodes) => {
            const readyNodes = availableNodes.filter((node) =>
                client.riffy.readyNodeNames.has(node.name)
            );
            return (
                readyNodes.find((node) => node.name === primaryNodeName) ||
                readyNodes.sort((a, b) => a.penalties - b.penalties)[0]
            );
        },
    });

    client.riffy.readyNodeNames = new Set();
    const getLeastUsedNodes = Object.getOwnPropertyDescriptor(
        Object.getPrototypeOf(client.riffy),
        "leastUsedNodes"
    )?.get;
    if (!getLeastUsedNodes) {
        throw new Error("Riffy leastUsedNodes getter is unavailable.");
    }
    Object.defineProperty(client.riffy, "leastUsedNodes", {
        configurable: true,
        get() {
            const nodes = getLeastUsedNodes
                .call(this)
                .filter((node) => this.readyNodeNames.has(node.name));
            const primaryNode = this.nodeMap.get(primaryNodeName);
            return this.readyNodeNames.has(primaryNodeName)
                ? [primaryNode, ...nodes.filter((node) => node !== primaryNode)]
                : nodes;
        },
    });

    patchRiffyResolve(client.riffy);

    // Load commands.
    loadCommands(client);

    // Load event handlers.
    const eventsPath = path.join(__dirname, "events");

    if (fs.existsSync(eventsPath)) {
        const eventFiles = fs
            .readdirSync(eventsPath)
            .filter((file) => file.endsWith(".js"));

        for (const file of eventFiles) {
            const event = require(path.join(eventsPath, file));

            if (event.once) {
                client.once(event.name, (...args) =>
                    event.execute(client, ...args)
                );
            } else {
                client.on(event.name, (...args) =>
                    event.execute(client, ...args)
                );
            }
        }
    }

    // Initialize Riffy player events.
    setupPlayerHandler(client);

    // Log player errors.
    client.riffy.on("playerError", (player, error) => {
        console.error(
            `[euphire] Player error in ${player.guildId} (${botId}):`,
            error
        );
    });

    // Forward Discord voice updates to Riffy.
    client.on("raw", (packet) => {
        if (
            packet.t !== GatewayDispatchEvents.VoiceStateUpdate &&
            packet.t !== GatewayDispatchEvents.VoiceServerUpdate
        ) {
            return;
        }

        if (
            packet.t === GatewayDispatchEvents.VoiceServerUpdate &&
            !packet.d?.endpoint
        ) {
            return;
        }

        try {
            client.riffy.updateVoiceState(packet);
        } catch (err) {
            if (String(err?.message || "").includes("endpoint")) return;

            console.error(
                `[euphire] Voice state update failed for ${botId}:`,
                err.message
            );
        }
    });

    return client;
}

// ======================================================
// MULTI-BOT CONFIGURATION
// ======================================================

const requiredBotConfigs = [
    {
        id: "euphie_main",
        token: process.env.BOT_TOKEN,
        name: "Euphie",
        isPrimary: true,
    },
    {
        id: "euphie_1",
        token: process.env.BOT_1_TOKEN,
        name: "Euphie (1)",
        isPrimary: false,
    },
    {
        id: "euphie_2",
        token: process.env.BOT_2_TOKEN,
        name: "Euphie (2)",
        isPrimary: false,
    },
    {
        id: "euphie_3",
        token: process.env.BOT_3_TOKEN,
        name: "Euphie (3)",
        isPrimary: false,
    },
];

const optionalBotConfigs = [
    {
        id: "euphie_4",
        token: process.env.BOT_4_TOKEN,
        name: "Euphie (4)",
        isPrimary: false,
    },
    {
        id: "euphie_5",
        token: process.env.BOT_5_TOKEN,
        name: "Euphie (5)",
        isPrimary: false,
    },
];

const botConfigs = [
    ...requiredBotConfigs,
    ...optionalBotConfigs.filter((bot) => Boolean(bot.token)),
];

// ======================================================
// VALIDATE BOT TOKENS
// ======================================================

const missingTokens = requiredBotConfigs.filter((bot) => !bot.token);

if (missingTokens.length > 0) {
    console.error("[euphire] Missing bot tokens:");

    for (const bot of missingTokens) {
        const envName = bot.isPrimary
            ? "BOT_TOKEN"
            : `BOT_${bot.id.split("_").pop().toUpperCase()}_TOKEN`;

        console.error(`  - ${bot.name}: missing ${envName}`);
    }

    console.error(
        "[euphire] Add the missing variables in your Render Environment settings."
    );

    process.exitCode = 1;
} else {
    // ======================================================
    // INITIALIZE MULTI-BOT COORDINATOR
    // ======================================================

    (async () => {
        try {
            await connectToMongoDB();
            await require("./utils/updateManager").markMaintenanceComplete();
            await coordinator.initialize(
                botConfigs,
                (token, botId) => createBotInstance(token, botId),
                (client) => client.riffy
            );

            coordinator.resetAllBotsToAvailable();

            // ======================================================
            // LOGIN ALL BOTS
            // ======================================================

            for (const client of coordinator.getAllClients()) {
                const botId = client.botId;
                const botConfig = botConfigs.find((bot) => bot.id === botId);
                const token = botConfig?.token;

                if (!token) {
                    console.error(`[euphire] No token found for ${botId}`);
                    continue;
                }

                client.once(Events.ClientReady, () => {
                    console.log(
                        `[euphire] ${botConfig.name} connected successfully (${botId})`
                    );

                    client.application?.emojis?.fetch?.().catch(() => {});
                    coordinator.markBotReconnected(botId);

                    const playbackRecovery = require("./utils/playbackRecovery");
                    console.log(
                        `[euphire] Restoring saved playback sessions for ${botId}`
                    );
                    playbackRecovery
                        .restoreClientSessions(client)
                        .catch((err) => {
                            console.error(
                                `[euphire] Failed to restore playback sessions for ${botId}:`,
                                err.message
                            );
                        })
                        .finally(async () => {
                            playbackRecovery.startCheckpointing(client);
                            await require("./utils/waitingRoom")
                                .refreshClientStatusBoards(client);
                        });
                });

                client.on("shardDisconnect", () => {
                    console.warn(`[euphire] ${botId} disconnected from Discord`);
                    coordinator.markBotDisconnected(botId);
                });

                client.on("shardReconnecting", () => {
                    console.log(`[euphire] ${botId} is reconnecting...`);
                });

                client.login(token).catch((err) => {
                    console.error(
                        `[euphire] Failed to login ${botId}:`,
                        err.message
                    );

                    coordinator.markBotDisconnected(botId);
                });
            }
        } catch (err) {
            console.error("[euphire] Startup failed; MongoDB is required:", err);
            server.close();
            process.exit(1);
        }
    })();
}

// ======================================================
// RIFFY TRACK-END SAFETY PATCH
// ======================================================

try {
    const { Player } = require("riffy/build/structures/Player");
    const originalTrackEnd = Player.prototype.trackEnd;

    if (typeof originalTrackEnd === "function") {
        Player.prototype.trackEnd = function trackEndSafe(
            player,
            track,
            payload
        ) {
            if (!track || !track.info) {
                this.playing = false;

                if (player?.queue?.length) {
                    try {
                        return player.play();
                    } catch (err) {
                        console.error(
                            "[euphire] Failed to resume queued track:",
                            err.message
                        );
                        return;
                    }
                }

                return this.riffy.emit("queueEnd", player);
            }

            return originalTrackEnd.call(this, player, track, payload);
        };
    }
} catch (err) {
    console.warn(
        "[euphire] Could not patch Riffy trackEnd:",
        err.message
    );
}

// ======================================================
// GLOBAL ERROR HANDLING
// ======================================================

process.on("unhandledRejection", (reason) => {
    const message =
        reason?.message || String(reason || "Unknown rejection");

    if (
        message.includes("Queue is empty") ||
        message.includes("Missing 'endpoint' property") ||
        message.includes("Cannot read properties of null (reading 'info')")
    ) {
        return;
    }

    if (message.includes("Making Node Request")) {
        console.warn("[euphire] Lavalink request failed:", message);
        return;
    }

    console.error("[euphire] Unhandled Rejection:", reason);
});

process.on("uncaughtException", (error) => {
    console.error("[euphire] Uncaught Exception:", error);
});

process.on("uncaughtExceptionMonitor", (error) => {
    console.error("[euphire] Uncaught Exception (monitor):", error);
});
