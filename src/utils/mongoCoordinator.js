const { getDB, getMongoClient, isDBConnected } = require('./database');
const { getGuildData, saveGuildData } = require('./mongoGuildData');

/**
 * MongoDB-based bot coordinator
 * Stores session ownership, DJ assignments, and bot status in MongoDB
 */
class MongoCoordinator {
    constructor() {
        this.botPriority = [];
        this.primaryBotId = null;
        this.clients = new Map(); // botId -> client
        this.riffyInstances = new Map(); // botId -> riffy
        this.botConfigs = [];
        
        // In-memory cache for fast lookups (synced with MongoDB)
        this.sessionOwners = new Map(); // voiceChannelId -> botId
        this.sessionDJs = new Map(); // voiceChannelId -> userId
        this.sessionChannels = new Map(); // voiceChannelId -> textChannelId
        this.sessionGuilds = new Map(); // voiceChannelId -> guildId
        this.botSessions = new Map(); // botId -> Set<voiceChannelId>
        this.botStatus = new Map(); // botId -> status
        this.sessionFlags = new Map(); // voiceChannelId -> Map<flag, value>
        this.developerTestBotSelections = new Map(); // guildId:userId -> botId
    }

    /**
     * Initialize the coordinator with bot configurations
     */
    async initialize(botConfigs, clientCreator, riffyAccessor) {
        this.botConfigs = botConfigs;
        
        // Sort by isPrimary flag, then by order in config
        const sorted = [...botConfigs].sort((a, b) => {
            if (a.isPrimary && !b.isPrimary) return -1;
            if (!a.isPrimary && b.isPrimary) return 1;
            return 0;
        });
        
        // Initialize all bots as available
        for (const config of sorted) {
            this.botPriority.push(config.id);
            this.botStatus.set(config.id, 'available');
            this.botSessions.set(config.id, new Set());
            
            if (config.isPrimary) {
                this.primaryBotId = config.id;
            }
            
            // Create client and riffy instance
            const client = clientCreator(config.token, config.id);
            const riffy = riffyAccessor(client);
            
            this.clients.set(config.id, client);
            this.riffyInstances.set(config.id, riffy);
        }
        
        // Load existing sessions from MongoDB
        if (isDBConnected()) {
            await this.loadSessionsFromDB();
        }

        // Start periodic check for orphaned bots (in non-existent channels)
        this.startOrphanedBotCheck();

        console.log(`[euphire] Bot coordinator initialized with ${this.botPriority.length} bots`);
        console.log(`[euphire] Primary bot: ${this.primaryBotId}`);
        console.log(`[euphire] Bot priority order: ${this.botPriority.join(' -> ')}`);
    }

    /**
     * Load existing sessions from MongoDB on startup
     */
    async loadSessionsFromDB() {
        if (!isDBConnected()) return;
        
        const db = getDB();
        const sessions = await db.collection('sessions').find({}).toArray();
        
        for (const session of sessions) {
            this.sessionOwners.set(session.voiceChannelId, session.botId);
            if (session.guildId) {
                this.sessionGuilds.set(
                    session.voiceChannelId,
                    String(session.guildId)
                );
            }
            if (session.userId) {
                this.sessionDJs.set(session.voiceChannelId, String(session.userId));
            }
            if (session.channelId) {
                this.sessionChannels.set(session.voiceChannelId, String(session.channelId));
            }
            if (session.flags && typeof session.flags === "object") {
                this.sessionFlags.set(
                    session.voiceChannelId,
                    new Map(Object.entries(session.flags))
                );
            }
            
            if (!this.botSessions.has(session.botId)) {
                this.botSessions.set(session.botId, new Set());
            }
            this.botSessions.get(session.botId).add(session.voiceChannelId);
        }
        
        console.log(`[euphire] Loaded ${sessions.length} sessions from MongoDB`);
    }

    /**
     * Save session to MongoDB
     */
    async saveSessionToDB(voiceChannelId, botId, guildId, userId = null, channelId = null) {
        if (!isDBConnected()) return;
        
        const db = getDB();
        const updateDoc = {
            voiceChannelId,
            botId,
            updatedAt: Date.now()
        };
        if (guildId) updateDoc.guildId = guildId;
        if (userId) updateDoc.userId = String(userId);
        if (channelId) updateDoc.channelId = String(channelId);

        await db.collection('sessions').updateOne(
            { voiceChannelId },
            {
                $set: updateDoc,
                $setOnInsert: { createdAt: Date.now() }
            },
            { upsert: true }
        );
    }

    /**
     * Delete session from MongoDB
     */
    async deleteSessionFromDB(voiceChannelId) {
        if (!isDBConnected()) return;
        
        const db = getDB();
        await Promise.all([
            db.collection('sessions').deleteOne({ voiceChannelId }),
            db.collection('voiceSessionStats').deleteOne({ voiceChannelId }),
        ]);
    }

    setSessionDJ(voiceChannelId, userId) {
        if (!voiceChannelId || !userId) return;
        this.sessionDJs.set(voiceChannelId, String(userId));
        this.updateStatusBoard(this.sessionGuilds.get(voiceChannelId));
    }

    async transferSessionDJ(voiceChannelId, userId) {
        const botId = this.sessionOwners.get(voiceChannelId);
        if (!voiceChannelId || !userId || !botId) {
            throw new Error("Cannot transfer ownership without an active session.");
        }

        const guildId = this.sessionGuilds.get(voiceChannelId);
        const channelId = this.sessionChannels.get(voiceChannelId);
        const update = {
            userId: String(userId),
            updatedAt: Date.now()
        };
        if (guildId) update.guildId = String(guildId);
        if (channelId) update.channelId = String(channelId);

        await getDB().collection('sessions').updateOne(
            { voiceChannelId },
            {
                $set: update,
                $setOnInsert: {
                    voiceChannelId,
                    botId,
                    createdAt: Date.now()
                }
            },
            { upsert: true }
        );

        this.setSessionDJ(voiceChannelId, userId);
        return true;
    }

    async moveSession(
        oldVoiceChannelId,
        newVoiceChannelId,
        botId,
        { guildId = null, channelId = null } = {}
    ) {
        if (!oldVoiceChannelId || !newVoiceChannelId || !botId) {
            throw new Error("Both voice channels and the bot ID are required to move a session.");
        }
        if (oldVoiceChannelId === newVoiceChannelId) return true;

        const oldOwner = this.sessionOwners.get(oldVoiceChannelId);
        const newOwner = this.sessionOwners.get(newVoiceChannelId);
        if (newOwner && newOwner !== botId) return false;
        if (oldOwner !== botId) {
            if (newOwner !== botId) return false;
            if (channelId) {
                await this.setSessionChannel(newVoiceChannelId, channelId);
            }
            return true;
        }

        const sessionDJ = this.getSessionDJ(oldVoiceChannelId);
        const sessionChannel =
            channelId || this.getSessionChannel(oldVoiceChannelId);
        const sessionGuildId =
            String(guildId || this.sessionGuilds.get(oldVoiceChannelId) || "");
        const now = Date.now();

        if (isDBConnected()) {
            const db = getDB();
            const mongoSession = getMongoClient().startSession();
            try {
                await mongoSession.withTransaction(async () => {
                    const destination = await db.collection("sessions").findOne(
                        { voiceChannelId: newVoiceChannelId },
                        { session: mongoSession }
                    );
                    if (destination && destination.botId !== botId) {
                        const error = new Error(
                            "The destination voice channel already has a session."
                        );
                        error.code = "VOICE_CHANNEL_SESSION_EXISTS";
                        throw error;
                    }

                    const source = await db.collection("sessions").findOne(
                        { voiceChannelId: oldVoiceChannelId, botId },
                        { session: mongoSession }
                    );
                    const update = {
                        voiceChannelId: newVoiceChannelId,
                        botId,
                        updatedAt: now,
                    };
                    if (sessionGuildId) update.guildId = sessionGuildId;
                    if (sessionDJ) update.userId = sessionDJ;
                    if (sessionChannel) update.channelId = sessionChannel;

                    if (source) {
                        if (destination) {
                            await db.collection("sessions").deleteOne(
                                { _id: destination._id },
                                { session: mongoSession }
                            );
                        }
                        await db.collection("sessions").updateOne(
                            { _id: source._id },
                            { $set: update },
                            { session: mongoSession }
                        );
                    } else {
                        await db.collection("sessions").updateOne(
                            { voiceChannelId: newVoiceChannelId },
                            {
                                $set: update,
                                $setOnInsert: { createdAt: now },
                            },
                            { upsert: true, session: mongoSession }
                        );
                    }

                    await db.collection("activeSessions").updateMany(
                        { voiceChannelId: oldVoiceChannelId },
                        { $set: { voiceChannelId: newVoiceChannelId } },
                        { session: mongoSession }
                    );
                    await db.collection("voiceSessionStats").updateOne(
                        { voiceChannelId: oldVoiceChannelId },
                        {
                            $set: {
                                voiceChannelId: newVoiceChannelId,
                                updatedAt: now,
                            },
                        },
                        { session: mongoSession }
                    );

                    const snapshotUpdate = {
                        voiceChannelId: newVoiceChannelId,
                        updatedAt: now,
                    };
                    if (sessionChannel) {
                        snapshotUpdate.textChannelId = sessionChannel;
                    }
                    await db.collection("playbackSessions").updateOne(
                        { guildId: sessionGuildId, botId },
                        { $set: snapshotUpdate },
                        { session: mongoSession }
                    );
                });
            } finally {
                await mongoSession.endSession();
            }
        }

        this.sessionOwners.delete(oldVoiceChannelId);
        this.sessionDJs.delete(oldVoiceChannelId);
        this.sessionChannels.delete(oldVoiceChannelId);
        this.sessionGuilds.delete(oldVoiceChannelId);
        this.sessionOwners.set(newVoiceChannelId, botId);
        if (sessionDJ) this.sessionDJs.set(newVoiceChannelId, sessionDJ);
        if (sessionChannel) this.sessionChannels.set(newVoiceChannelId, sessionChannel);
        if (sessionGuildId) this.sessionGuilds.set(newVoiceChannelId, sessionGuildId);

        if (!this.botSessions.has(botId)) {
            this.botSessions.set(botId, new Set());
        }
        this.botSessions.get(botId).delete(oldVoiceChannelId);
        this.botSessions.get(botId).add(newVoiceChannelId);
        this.updateStatusBoard(sessionGuildId);
        this._moveVoiceChannelSessionPermissions(
            sessionGuildId,
            oldVoiceChannelId,
            newVoiceChannelId
        );
        this._moveSessionFlags(oldVoiceChannelId, newVoiceChannelId);
        return true;
    }

    /**
     * Session permissions are scoped to a voice session, not a channel.
     * Clear the stored rules for a voice channel without blocking the caller;
     * the in-memory guild store is updated synchronously and MongoDB is
     * persisted in the background.
     */
    _sessionPermissionStoreHasRules(store) {
        if (!store || typeof store !== "object") return false;
        return (
            Object.keys(store.allows || {}).length > 0 ||
            Object.keys(store.denies || {}).length > 0 ||
            (store.allowEveryone || []).length > 0 ||
            (store.denyEveryone || []).length > 0
        );
    }

    _clearVoiceChannelSessionPermissions(guildId, voiceChannelId) {
        if (!guildId || !voiceChannelId) return;
        try {
            const guildData = getGuildData(guildId);
            const store = guildData?.sessionPermissionsByChannel?.[voiceChannelId];
            if (!store) return;
            const hadRules = this._sessionPermissionStoreHasRules(store);
            delete guildData.sessionPermissionsByChannel[voiceChannelId];
            if (hadRules) {
                saveGuildData(guildId, guildData).catch(() => {});
            }
        } catch (error) {
            console.warn(
                `[euphire] Failed to clear session permissions for VC ${voiceChannelId}:`,
                error.message
            );
        }
    }

    /**
     * When a session moves to a different voice channel, carry its session
     * permission rules with it and drop any stale rules on the new channel.
     */
    _moveVoiceChannelSessionPermissions(
        guildId,
        oldVoiceChannelId,
        newVoiceChannelId
    ) {
        if (!guildId || !oldVoiceChannelId || !newVoiceChannelId) return;
        if (oldVoiceChannelId === newVoiceChannelId) return;
        try {
            const guildData = getGuildData(guildId);
            const stores = guildData?.sessionPermissionsByChannel;
            if (!stores) return;
            const oldStore = stores[oldVoiceChannelId];
            const newStore = stores[newVoiceChannelId];
            const hadRules =
                this._sessionPermissionStoreHasRules(oldStore) ||
                this._sessionPermissionStoreHasRules(newStore);
            delete stores[oldVoiceChannelId];
            delete stores[newVoiceChannelId];
            if (oldStore) stores[newVoiceChannelId] = oldStore;
            if (hadRules) {
                saveGuildData(guildId, guildData).catch(() => {});
            }
        } catch (error) {
            console.warn(
                `[euphire] Failed to move session permissions from VC ${oldVoiceChannelId} to ${newVoiceChannelId}:`,
                error.message
            );
        }
    }

    getSessionDJ(voiceChannelId) {
        if (!voiceChannelId) return null;
        return this.sessionDJs.get(voiceChannelId) || null;
    }

    /**
     * Session-scoped flags (e.g. 24/7 mode). Stored per voice session and
     * cleared when the session ends; persisted on the session document so
     * they survive bot restarts mid-session.
     */
    setSessionFlag(voiceChannelId, flag, value) {
        if (!voiceChannelId || !flag) return;
        let flags = this.sessionFlags.get(voiceChannelId);
        if (!flags) {
            flags = new Map();
            this.sessionFlags.set(voiceChannelId, flags);
        }
        flags.set(flag, value);
        this._persistSessionFlags(voiceChannelId);
    }

    getSessionFlag(voiceChannelId, flag) {
        if (!voiceChannelId || !flag) return null;
        return this.sessionFlags.get(voiceChannelId)?.get(flag) ?? null;
    }

    clearSessionFlags(voiceChannelId) {
        if (!voiceChannelId) return;
        this.sessionFlags.delete(voiceChannelId);
        if (isDBConnected()) {
            getDB()
                .collection("sessions")
                .updateOne(
                    { voiceChannelId },
                    { $unset: { flags: "" } }
                )
                .catch(() => {});
        }
    }

    _moveSessionFlags(oldVoiceChannelId, newVoiceChannelId) {
        if (!oldVoiceChannelId || !newVoiceChannelId) return;
        if (oldVoiceChannelId === newVoiceChannelId) return;
        const flags = this.sessionFlags.get(oldVoiceChannelId);
        this.sessionFlags.delete(oldVoiceChannelId);
        this.sessionFlags.delete(newVoiceChannelId);
        if (flags && flags.size) {
            this.sessionFlags.set(newVoiceChannelId, flags);
        }
        this._persistSessionFlags(newVoiceChannelId);
    }

    _persistSessionFlags(voiceChannelId) {
        if (!voiceChannelId || !isDBConnected()) return;
        const flags = this.sessionFlags.get(voiceChannelId);
        const update =
            flags && flags.size
                ? { $set: { flags: Object.fromEntries(flags) } }
                : { $unset: { flags: "" } };
        getDB()
            .collection("sessions")
            .updateOne({ voiceChannelId }, update)
            .catch((error) => {
                console.warn(
                    `[euphire] Failed to persist session flags for VC ${voiceChannelId}:`,
                    error.message
                );
            });
    }

    getUserSessionInGuild(userId, guildId, excludeVoiceChannelId = null) {
        const targetUserId = String(userId || "");
        const targetGuildId = String(guildId || "");
        if (!targetUserId || !targetGuildId) return null;

        for (const [voiceChannelId, sessionDJ] of this.sessionDJs) {
            if (
                sessionDJ !== targetUserId ||
                voiceChannelId === excludeVoiceChannelId
            ) {
                continue;
            }

            const botId = this.sessionOwners.get(voiceChannelId);
            if (!botId) continue;

            let sessionGuildId = this.sessionGuilds.get(voiceChannelId);
            if (!sessionGuildId) {
                const client = this.getClient(botId);
                sessionGuildId =
                    client?.channels?.cache?.get(voiceChannelId)?.guildId ||
                    client?.guilds?.cache?.find((guild) =>
                        guild.channels.cache.has(voiceChannelId)
                    )?.id;
            }
            if (String(sessionGuildId || "") !== targetGuildId) continue;

            const client = this.getClient(botId);
            const guild = client?.guilds?.cache?.get(targetGuildId);
            if (
                guild &&
                this.resolveSessionOwner(voiceChannelId, guild) === botId &&
                this.getSessionDJ(voiceChannelId) === targetUserId
            ) {
                return { botId, voiceChannelId };
            }
        }

        return null;
    }

    setSessionChannel(voiceChannelId, channelId) {
        if (!voiceChannelId || !channelId) return;
        const textChannelId = String(channelId);
        this.sessionChannels.set(voiceChannelId, textChannelId);
        if (!isDBConnected()) return Promise.resolve(false);

        const botId = this.sessionOwners.get(voiceChannelId);
        return getDB().collection('sessions').updateOne(
            { voiceChannelId },
            {
                $set: {
                    voiceChannelId,
                    channelId: textChannelId,
                    ...(botId ? { botId } : {}),
                    updatedAt: Date.now()
                }
            },
            { upsert: true }
        ).then(() => true).catch((err) => {
            console.error(`[euphire] Failed to save text channel for voice session ${voiceChannelId}:`, err.message);
            return false;
        });
    }

    getSessionChannel(voiceChannelId) {
        if (!voiceChannelId) return null;
        return this.sessionChannels.get(voiceChannelId) || null;
    }

    updateStatusBoard(guildId) {
        if (!guildId) return;
        require("./waitingRoomStatus")
            .updateWaitingRoomStatus(guildId)
            .catch((error) => {
                console.error(
                    `[euphire] Failed to refresh the Euphie status board in guild ${guildId}:`,
                    error
                );
            });
    }

    /**
     * Reserve a bot for a voice channel
     */
    async reserveBot(voiceChannelId, userId, guildId) {
        // Find first available bot in priority order
        for (const botId of this.botPriority) {
            if (this.isBotAvailable(botId)) {
                return await this.reserveSpecificBot(voiceChannelId, userId, botId, guildId);
            }
        }
        return false;
    }

    /**
     * Reserve a specific bot for a voice channel
     */
    async reserveSpecificBot(voiceChannelId, userId, botId, guildId, force = false) {
        const existingOwner = this.sessionOwners.get(voiceChannelId);
        const hadExistingOwner = Boolean(existingOwner);
        if (existingOwner && existingOwner !== botId) {
            console.log(
                `[euphire] Cannot reserve VC ${voiceChannelId} for bot ${botId}; it is owned by ${existingOwner}`
            );
            return false;
        }

        // Prevent reserving any bot that is already occupied in a DIFFERENT voice channel in THIS guild
        if (guildId) {
            const currentVcInGuild = this.getBotVoiceChannelInGuild(botId, guildId);
            if (currentVcInGuild && currentVcInGuild !== voiceChannelId) {
                console.log(`[euphire] Cannot reserve bot ${botId} for VC ${voiceChannelId} - already occupied in guild ${guildId} VC ${currentVcInGuild}`);
                return false;
            }
        }

        if (!force && guildId && !this.isBotAvailable(botId, guildId)) {
            return false;
        }
        
        // Update in-memory maps
        this.sessionOwners.set(voiceChannelId, botId);
        if (guildId) {
            this.sessionGuilds.set(voiceChannelId, String(guildId));
        }
        if (userId) {
            this.sessionDJs.set(voiceChannelId, String(userId));
        }
        if (!this.botSessions.has(botId)) {
            this.botSessions.set(botId, new Set());
        }
        this.botSessions.get(botId).add(voiceChannelId);

        // Save to MongoDB
        await this.saveSessionToDB(voiceChannelId, botId, guildId, userId);
        if (guildId && !hadExistingOwner) {
            this._clearVoiceChannelSessionPermissions(guildId, voiceChannelId);
            this.clearSessionFlags(voiceChannelId);
        }
        this.updateStatusBoard(guildId);

        return true;
    }

    /**
     * Release a bot from a voice channel
     */
    async releaseBot(voiceChannelId, expectedBotId = null) {
        const botId = this.sessionOwners.get(voiceChannelId);
        if (!botId || (expectedBotId && botId !== expectedBotId)) return;
        const client = this.getClient(botId);
        const guildId =
            this.sessionGuilds.get(voiceChannelId) ||
            client?.channels?.cache?.get(voiceChannelId)?.guild?.id ||
            client?.guilds?.cache?.find((guild) =>
                guild.channels.cache.has(voiceChannelId)
            )?.id;

        console.log(`[euphire] Releasing bot ${botId} from voice channel ${voiceChannelId}`);

        // Update in-memory maps
        this.sessionOwners.delete(voiceChannelId);
        this.sessionDJs.delete(voiceChannelId);
        this.sessionChannels.delete(voiceChannelId);
        this.sessionGuilds.delete(voiceChannelId);
        if (this.botSessions.has(botId)) {
            this.botSessions.get(botId).delete(voiceChannelId);
        }

        // Mark bot as available if no more sessions
        if (!this.botSessions.has(botId) || this.botSessions.get(botId).size === 0) {
            this.markBotAvailable(botId);
            console.log(`[euphire] Bot ${botId} marked as available (no more sessions)`);
        }

        // Delete from MongoDB
        await this.deleteSessionFromDB(voiceChannelId);
        this._clearVoiceChannelSessionPermissions(guildId, voiceChannelId);
        this.sessionFlags.delete(voiceChannelId);
        this.updateStatusBoard(guildId);

        console.log(`[euphire] Released bot ${botId} from voice channel ${voiceChannelId}`);
    }

    /**
     * Get the session owner for a voice channel
     */
    getSessionOwner(voiceChannelId) {
        return this.sessionOwners.get(voiceChannelId);
    }

    getDeveloperTestBot(userId, guildId) {
        if (!userId || !guildId) return null;
        return this.developerTestBotSelections.get(
            `${String(guildId)}:${String(userId)}`
        ) || null;
    }

    setDeveloperTestBot(userId, guildId, botId) {
        if (!userId || !guildId || !this.clients.has(botId)) return false;
        this.developerTestBotSelections.set(
            `${String(guildId)}:${String(userId)}`,
            botId
        );
        return true;
    }

    clearDeveloperTestBot(userId, guildId) {
        if (!userId || !guildId) return false;
        return this.developerTestBotSelections.delete(
            `${String(guildId)}:${String(userId)}`
        );
    }

    /**
     * Resolve session owner for a voice channel, with fallback to active bot voice states and players.
     */
     resolveSessionOwner(voiceChannelId, guild = null) {
        if (!voiceChannelId) return null;
        let owner = this.sessionOwners.get(voiceChannelId);
        if (owner) {
            const client = this.getClient(owner);
            if (client && client.user) {
                const targetGuild = (guild && client.guilds?.cache?.get(guild.id)) ||
                    client.channels?.cache?.get(voiceChannelId)?.guild ||
                    client.guilds?.cache?.find(g => g.channels.cache.has(voiceChannelId));
                const myMember = targetGuild?.members?.cache?.get(client.user.id) || targetGuild?.members?.me;
                const isVoiceConnected = myMember?.voice?.channelId === voiceChannelId;
                const riffyPlayer = client.riffy?.players?.get(targetGuild?.id);
                const hasRiffyVoice = riffyPlayer && riffyPlayer.voiceChannel === voiceChannelId;

                if (isVoiceConnected || hasRiffyVoice) {
                    return owner;
                }
            }
            // Stale session detected! Release and continue search
            console.log(`[euphire] Stale session owner ${owner} for VC ${voiceChannelId}, clearing`);
            this.releaseBot(voiceChannelId);
            owner = null;
        }

        // Check if any bot client is physically connected to this voice channel
        for (const client of this.getAllClients()) {
            if (!client.user) continue;

            const vc = client.channels?.cache?.get(voiceChannelId);
            const targetGuild =
                (guild && client.guilds?.cache?.get(guild.id)) ||
                vc?.guild ||
                client.guilds?.cache?.find((g) =>
                    g.channels.cache.has(voiceChannelId)
                );
            let isConnected = false;

            // 1. Check voice channel members if cached
            if (vc?.members?.has(client.user.id)) {
                isConnected = true;
            }

            // 2. Check guild member me voice state
            if (!isConnected) {
                const myMember = targetGuild?.members?.cache?.get(client.user.id) || targetGuild?.members?.me;
                if (myMember?.voice?.channelId === voiceChannelId) {
                    isConnected = true;
                }
            }

            // 3. Check riffy player
            if (client.riffy?.players) {
                for (const [, p] of client.riffy.players) {
                    if (p && p.voiceChannel === voiceChannelId) {
                        isConnected = true;
                        break;
                    }
                }
            }

            if (isConnected) {
                owner = client.botId;
                this.sessionOwners.set(voiceChannelId, owner);
                if (!this.botSessions.has(owner)) {
                    this.botSessions.set(owner, new Set());
                }
                this.botSessions.get(owner).add(voiceChannelId);
                this.botStatus.set(owner, 'active');
                if (guild?.id) {
                    this.saveSessionToDB(voiceChannelId, owner, guild.id).catch(() => {});
                }
                return owner;
            }
        }

        return null;
    }

    /**
     * Get the client for a bot
     */
    getClient(botId) {
        return this.clients.get(botId);
    }

    /**
     * Get the riffy instance for a bot
     */
    getRiffy(botId) {
        return this.riffyInstances.get(botId);
    }

    /**
     * Get the voice channel ID a bot is currently connected to in a specific guild
     */
    getBotVoiceChannelInGuild(botId, guildId) {
        if (!botId || !guildId) return null;
        const client = this.getClient(botId);
        if (!client || !client.user) return null;

        const guild = client.guilds?.cache?.get(guildId);
        if (!guild) return null;

        // 1. Check guild voiceStates cache (always kept fresh in real-time by Discord Gateway)
        const vs = guild.voiceStates?.cache?.get(client.user.id);
        if (vs?.channelId) return vs.channelId;

        const me = guild.members?.cache?.get(client.user.id) || guild.members?.me;
        if (me?.voice?.channelId) return me.voice.channelId;

        // 2. Check riffy player for this guild
        const player = client.riffy?.players?.get(guildId);
        if (player?.voiceChannel) return player.voiceChannel;

        // 3. Check sessions for this guild
        const sessions = this.botSessions.get(botId);
        if (sessions) {
            for (const vcId of sessions) {
                if (guild.channels?.cache?.has(vcId)) {
                    return vcId;
                }
            }
        }

        return null;
    }

    /**
     * Get the voice channel ID a bot is currently connected to
     * If guildId is provided, returns the channel in that guild.
     */
    getBotVoiceChannel(botId, guildId = null) {
        if (guildId) {
            return this.getBotVoiceChannelInGuild(botId, guildId);
        }

        const client = this.getClient(botId);
        if (!client || !client.user) return null;

        // 1. Check Discord voice states across all guilds (always kept fresh by Gateway)
        if (client.guilds?.cache) {
            for (const [, guild] of client.guilds.cache) {
                const vs = guild.voiceStates?.cache?.get(client.user.id);
                if (vs?.channelId) return vs.channelId;

                const me = guild.members?.cache?.get(client.user.id) || guild.members?.me;
                if (me?.voice?.channelId) return me.voice.channelId;
            }
        }

        // 2. Check riffy players
        if (client.riffy?.players) {
            for (const [, p] of client.riffy.players) {
                if (p && p.voiceChannel) {
                    return p.voiceChannel;
                }
            }
        }

        return null;
    }

    /**
     * Check if a bot is available.
     * If guildId is provided, checks if bot is available to play in THAT specific guild.
     */
    isBotAvailable(botId, guildId = null) {
        const client = this.getClient(botId);
        if (!client || !client.isReady() || !client.user) {
            return false;
        }

        if (this.botStatus.get(botId) === 'disconnected') {
            return false;
        }

        // If guildId is specified, the bot must be in that guild and NOT in a voice channel in that guild
        if (guildId) {
            const guild = client.guilds?.cache?.get(guildId);
            if (!guild) return false;

            const vcInGuild = this.getBotVoiceChannelInGuild(botId, guildId);
            if (vcInGuild) {
                return false; // Already in a voice channel in THIS guild
            }
            return true;
        }

        return true;
    }

    /**
     * Check if any bot is available in a guild
     */
    hasAnyAvailableBot(guildId = null) {
        for (const botId of this.botPriority) {
            if (this.isBotAvailable(botId, guildId)) {
                return true;
            }
        }
        return false;
    }

    /**
     * Get the first bot present in a guild (by priority order)
     */
    getFirstBotInGuild(guildId) {
        if (!guildId) return this.primaryBotId;
        for (const botId of this.botPriority) {
            const client = this.getClient(botId);
            if (client && client.isReady() && client.guilds.cache.has(guildId)) {
                return botId;
            }
        }
        return this.primaryBotId;
    }

    /**
     * Get the first available bot present in a guild (by priority order)
     */
    getAvailableBotInGuild(guildId) {
        for (const botId of this.botPriority) {
            if (this.isBotAvailable(botId, guildId)) {
                return botId;
            }
        }
        return null;
    }

    /**
     * Check if a bot should handle a command.
     * Supports both (botId, guildId, voiceChannelId, isMusicCommand)
     * and legacy (botId, voiceChannelId, isMusicCommand)
     */
    shouldHandleCommand(botId, arg2, arg3, arg4, userId = null) {
        let guildId = null;
        let voiceChannelId = null;
        let isMusicCommand = false;

        if (typeof arg4 === "boolean") {
            // New signature: (botId, guildId, voiceChannelId, isMusicCommand)
            guildId = arg2;
            voiceChannelId = arg3;
            isMusicCommand = arg4;
        } else {
            // Legacy signature: (botId, voiceChannelId, isMusicCommand)
            voiceChannelId = arg2;
            isMusicCommand = Boolean(arg3);
        }

        // 1. If guildId is provided, this bot MUST be in the guild to handle commands in it
        if (guildId) {
            const client = this.getClient(botId);
            if (client && !client.guilds.cache.has(guildId)) {
                return false;
            }
        }

        // 2. If user is in a voice channel with an active session, only that session owner responds
        if (voiceChannelId) {
            const guild = guildId ? this.getClient(botId)?.guilds?.cache?.get(guildId) : null;
            const sessionOwner = this.resolveSessionOwner(voiceChannelId, guild);
            if (sessionOwner) {
                return botId === sessionOwner;
            }
        }

        // Developer test routing applies only when there is no existing session owner.
        if (userId && guildId) {
            const testBotId = this.getDeveloperTestBot(userId, guildId);
            if (testBotId) {
                const testClient = this.getClient(testBotId);
                const isReady = !testClient?.isReady || testClient.isReady();
                if (
                    isReady &&
                    testClient?.guilds?.cache?.has(guildId)
                ) {
                    return botId === testBotId;
                }

                this.clearDeveloperTestBot(userId, guildId);
                console.warn(
                    `[euphire] Cleared stale developer test-bot selection for ${userId} in guild ${guildId}`
                );
            }
        }

        // 3. For music commands when user is in a voice channel:
        if (isMusicCommand && voiceChannelId) {
            const availableBotId = this.getAvailableBotInGuild(guildId);
            if (availableBotId) {
                return botId === availableBotId;
            }
            // No bot available in this guild - let the first bot present in this guild handle it to report the error
            const firstBotInGuild = this.getFirstBotInGuild(guildId);
            return botId === firstBotInGuild;
        }

        // 4. For non-music commands (e!profile, e!help, etc.) or when user is not in VC:
        // The first bot present in this guild handles it
        const firstBotInGuild = this.getFirstBotInGuild(guildId);
        return botId === firstBotInGuild;
    }

    /**
     * Mark a bot as reserved
     */
    markBotReserved(botId) {
        // No-op: bot availability is tracked per-guild now
    }

    /**
     * Mark a bot as active
     */
    async markBotActive(botId, voiceChannelId) {
        // Update session in MongoDB with active status
        if (voiceChannelId) {
            await this.saveSessionToDB(voiceChannelId, botId, null);
        }
    }

    /**
     * Mark a bot as available
     */
    markBotAvailable(botId) {
        this.botStatus.set(botId, 'available');
    }

    /**
     * Mark a bot as disconnected
     */
    markBotDisconnected(botId) {
        const oldStatus = this.botStatus.get(botId);
        this.botStatus.set(botId, 'disconnected');
        // console.log(`[euphire] Bot ${botId} marked as disconnected (was: ${oldStatus})`);
        
        // Release all sessions for this bot
        const sessions = this.botSessions.get(botId);
        if (sessions) {
            for (const voiceChannelId of sessions) {
                this.releaseBot(voiceChannelId);
            }
        }
    }

    /**
     * Mark a bot as reconnected
     */
    markBotReconnected(botId) {
        const currentVc = this.getBotVoiceChannel(botId);
        if (!currentVc) {
            this.botStatus.set(botId, 'available');
        } else {
            this.botStatus.set(botId, 'active');
        }
        // console.log(`[euphire] Bot ${botId} marked as reconnected`);
    }

    /**
     * Reset all bots to available state (only if not currently in voice)
     */
    resetAllBotsToAvailable() {
        for (const botId of this.botPriority) {
            const currentVc = this.getBotVoiceChannel(botId);
            if (!currentVc) {
                this.botStatus.set(botId, 'available');
                console.log(`[euphire] Force reset bot ${botId} to available`);
            } else {
                this.botStatus.set(botId, 'active');
                console.log(`[euphire] Bot ${botId} is in voice channel ${currentVc}, keeping active`);
            }
        }
    }

    /**
     * Get all clients (for monitoring/status)
     */
    getAllClients() {
        return Array.from(this.clients.values());
    }

    /**
     * Start periodic check for orphaned bots (in non-existent channels or disconnected)
     */
    startOrphanedBotCheck() {
        setInterval(async () => {
            for (const [voiceChannelId, botId] of this.sessionOwners.entries()) {
                const client = this.getClient(botId);
                if (client && client.isReady()) {
                    let inVoice = false;
                    for (const [, g] of client.guilds.cache) {
                        const me = g.members?.cache?.get(client.user.id) || g.members?.me;
                        if (me?.voice?.channelId === voiceChannelId) {
                            inVoice = true;
                            break;
                        }
                    }
                    if (!inVoice) {
                        const player = client.riffy?.players?.get(client.channels?.cache?.get(voiceChannelId)?.guild?.id);
                        if (player && player.voiceChannel === voiceChannelId) {
                            inVoice = true;
                        }
                    }
                    if (!inVoice) {
                        console.log(`[euphire] Orphaned session detected: bot ${botId} not in VC ${voiceChannelId}, releasing`);
                        await this.releaseBot(voiceChannelId);
                    }
                }
            }
        }, 30000); // Check every 30 seconds
    }
}

module.exports = new MongoCoordinator();
