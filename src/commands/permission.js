const {
    SlashCommandBuilder,
    MessageFlags,
    EmbedBuilder,
} = require("discord.js");
const { getPrefix } = require("../utils/prefixStore");
const {
    AVAILABLE_PERMISSIONS,
    ALL_PERMISSIONS,
    normalizePermission,
    isSessionOwnerOrDj,
    isDj,
    grantPermission,
    denyPermission,
    resetPermissions,
    ensureAllowMaps,
} = require("../utils/permissions");
const { getUserData } = require("../utils/mongoUserData");
const coordinator = require("../utils/mongoCoordinator");

function formatAvailablePermissions() {
    return Object.values(AVAILABLE_PERMISSIONS)
        .map(({ name, description }) => `\`${name}\` - ${description}`)
        .join("\n");
}

function replyInvalidPermission(interaction, permission) {
    const embed = new EmbedBuilder()
        .setColor(0xed4245)
        .setDescription(
            `${permission} is not a valid permission\n\n**Available permissions**\n${formatAvailablePermissions()}`
        );
    const payload = { embeds: [embed] };
    if (!interaction.message) payload.flags = MessageFlags.Ephemeral;
    return interaction.reply(payload);
}

function replyInvalidUser(interaction, user) {
    const embed = new EmbedBuilder()
        .setColor(0xed4245)
        .setDescription(`${user} is not a valid user`);
    const payload = { embeds: [embed] };
    if (!interaction.message) payload.flags = MessageFlags.Ephemeral;
    return interaction.reply(payload);
}

function replyUsage(interaction, commandName) {
    const info = require("./help").getCommandHelpInfo(commandName);
    if (!info) {
        throw new Error(`Missing permission help information for "${commandName}".`);
    }
    const prefix = getPrefix(interaction.guild?.id);
    const payload = {
        content: `Usage: ${prefix}${info.usage}\nDescription: ${info.desc}`,
    };
    if (!interaction.message) payload.flags = MessageFlags.Ephemeral;
    return interaction.reply(payload);
}

function parseTarget(interaction, tokens, defaultType = "everyone") {
    // 1. Check slash options
    const slashUser = interaction.options?.getUser?.("user") || interaction.options?.getUser?.("target");
    if (slashUser) {
        return { type: "user", id: slashUser.id, name: slashUser.username, obj: slashUser };
    }
    const slashRole = interaction.options?.getRole?.("role");
    if (slashRole) {
        return { type: "role", id: slashRole.id, name: slashRole.name, obj: slashRole };
    }
    const slashTarget = interaction.options?.getString?.("target")?.trim();
    if (slashTarget) {
        const normalized = slashTarget.toLowerCase();
        if (normalized === "everyone" || normalized === "@everyone") {
            return { type: "everyone", id: "everyone", name: "everyone" };
        }
        if (normalized === "all") {
            return { type: "all", id: "all", name: "all" };
        }
        if (slashTarget.startsWith("@") && !slashTarget.startsWith("<@")) {
            return { type: "invalid-user", input: slashTarget };
        }
        const idMatch = slashTarget.match(/^<@!?(\d+)>$/);
        const roleMatch = slashTarget.match(/^<@&(\d+)>$/);
        const id = idMatch?.[1] || roleMatch?.[1] || slashTarget;
        if (/^\d{17,20}$/.test(id)) {
            if (roleMatch || interaction.guild?.roles?.cache?.has(id)) {
                const role = interaction.guild?.roles?.cache?.get(id);
                return { type: "role", id, name: role?.name || id };
            }
            const user = interaction.guild?.members?.cache?.get(id)?.user;
            return { type: "user", id, name: user?.username || id };
        }
        return { type: "invalid-user", input: slashTarget };
    }

    // 2. Check message mentions
    const mentions = interaction.message?.mentions;
    if (mentions) {
        if (mentions.roles?.size) {
            const role = mentions.roles.first();
            const mentionIndex = tokens.findIndex((token) =>
                new RegExp(`^<@&?${role.id}>$`).test(token)
            );
            if (mentionIndex !== -1) tokens.splice(mentionIndex, 1);
            return { type: "role", id: role.id, name: role.name, obj: role };
        }
        const botId = interaction.client?.user?.id;
        const users = mentions.users?.filter((u) => u.id !== botId);
        if (users?.size) {
            const user = users.first();
            const mentionIndex = tokens.findIndex((token) =>
                new RegExp(`^<@!?${user.id}>$`).test(token)
            );
            if (mentionIndex !== -1) tokens.splice(mentionIndex, 1);
            return { type: "user", id: user.id, name: user.username, obj: user };
        }
    }

    // 3. Scan tokens
    for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i].toLowerCase();
        if (token === "everyone" || token === "@everyone") {
            tokens.splice(i, 1);
            return { type: "everyone", id: "everyone", name: "everyone" };
        }
        if (token === "all") {
            tokens.splice(i, 1);
            return { type: "all", id: "all", name: "all" };
        }
        // Match user mention <@123...> or role mention <@&123...>
        const userMentionMatch = token.match(/^<@!?(\d+)>$/);
        if (userMentionMatch) {
            const id = userMentionMatch[1];
            tokens.splice(i, 1);
            const user = interaction.guild?.members?.cache?.get(id)?.user || interaction.client?.users?.cache?.get(id);
            return { type: "user", id, name: user ? user.username : id };
        }
        const roleMentionMatch = token.match(/^<@&(\d+)>$/);
        if (roleMentionMatch) {
            const id = roleMentionMatch[1];
            tokens.splice(i, 1);
            const role = interaction.guild?.roles?.cache?.get(id);
            return { type: "role", id, name: role ? role.name : id };
        }
        if (token.startsWith("@") && token !== "@everyone") {
            const input = tokens.splice(i, 1)[0];
            return { type: "invalid-user", input };
        }
        // Match raw ID
        if (/^\d{17,20}$/.test(token)) {
            const id = token;
            tokens.splice(i, 1);
            if (interaction.guild?.roles?.cache?.has(id)) {
                return { type: "role", id, name: interaction.guild.roles.cache.get(id).name };
            }
            const user = interaction.guild?.members?.cache?.get(id)?.user;
            return { type: "user", id, name: user ? user.username : id };
        }
    }

    if (defaultType === "everyone") {
        return { type: "everyone", id: "everyone", name: "everyone" };
    }
    return null;
}

function parseScope(tokens) {
    let scope = "session";
    for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i].toLowerCase();
        if (t === "--server" || t === "-server" || t === "server") {
            scope = "server";
            tokens.splice(i, 1);
            break;
        } else if (t === "--self" || t === "-self" || t === "self") {
            scope = "self";
            tokens.splice(i, 1);
            break;
        } else if (t === "--session" || t === "-session" || t === "session") {
            scope = "session";
            tokens.splice(i, 1);
            break;
        }
    }
    return scope;
}

function formatTargetDisplay(target) {
    if (!target || target.type === "everyone" || target.id === "everyone") {
        return "everyone";
    }
    if (target.type === "all" || target.id === "all") {
        return "all";
    }
    if (target.type === "role") {
        return `<@&${target.id}>`;
    }
    return `<@${target.id}>`;
}

module.exports = {
    aliases: [
        "permissions",
        "perms",
        "permissionsallow",
        "permissionallow",
        "allowpermission",
        "permissionsdeny",
        "permissiondeny",
        "denypermission",
        "permissionsallowall",
        "permissionallowall",
        "allowallpermissions",
        "permissionsdenyall",
        "permissiondenyall",
        "denyallpermissions",
        "permissionsremoveall",
        "permissionremoveall",
        "removeallpermissions",
        "permissionsreset",
        "permissionreset",
        "resetpermissions",
        "permissionsadd",
        "permissionadd",
        "addpermission",
        "permissionsremove",
        "permissionremove",
        "removepermission",
    ],
    data: new SlashCommandBuilder()
        .setName("permission")
        .setDescription("Manage music permissions (active session owner/DJ only)")
        .addSubcommand((sub) =>
            sub
                .setName("allow")
                .setDescription("Allow a permission (active session owner/DJ only)")
                .addStringOption((opt) =>
                    opt
                        .setName("permission")
                        .setDescription("Permission to allow (e.g. add track, leave, volume)")
                        .setRequired(true)
                )
                .addUserOption((opt) => opt.setName("user").setDescription("User to allow").setRequired(false))
                .addRoleOption((opt) => opt.setName("role").setDescription("Role to allow").setRequired(false))
                .addStringOption((opt) =>
                    opt
                        .setName("scope")
                        .setDescription("Permission scope")
                        .addChoices(
                            { name: "session", value: "session" },
                            { name: "server", value: "server" },
                            { name: "self", value: "self" }
                        )
                        .setRequired(false)
                )
        )
        .addSubcommand((sub) =>
            sub
                .setName("deny")
                .setDescription("Deny a permission (active session owner/DJ only)")
                .addStringOption((opt) =>
                    opt
                        .setName("permission")
                        .setDescription("Permission to deny")
                        .setRequired(true)
                )
                .addUserOption((opt) => opt.setName("user").setDescription("User to deny").setRequired(false))
                .addRoleOption((opt) => opt.setName("role").setDescription("Role to deny").setRequired(false))
                .addStringOption((opt) =>
                    opt
                        .setName("scope")
                        .setDescription("Permission scope")
                        .addChoices(
                            { name: "session", value: "session" },
                            { name: "server", value: "server" },
                            { name: "self", value: "self" }
                        )
                        .setRequired(false)
                )
        )
        .addSubcommand((sub) =>
            sub
                .setName("reset")
                .setDescription("Reset permissions (active session owner/DJ only)")
                .addStringOption((opt) => opt.setName("target").setDescription("role, user, everyone, or all").setRequired(false))
                .addStringOption((opt) =>
                    opt
                        .setName("scope")
                        .setDescription("Permission scope")
                        .addChoices(
                            { name: "session", value: "session" },
                            { name: "server", value: "server" },
                            { name: "self", value: "self" }
                        )
                        .setRequired(false)
                )
        ),

    async execute(interaction, client) {
        const guildId = interaction.guild?.id;
        if (!guildId) return;

        const prefix = getPrefix(guildId);

        // Resolve active player if any
        const voiceChannelId = interaction.member?.voice?.channel?.id;
        const guildData = await ensureAllowMaps(guildId, voiceChannelId);
        const sessionOwner = voiceChannelId
            ? coordinator.resolveSessionOwner(voiceChannelId, interaction.guild) || coordinator.getSessionOwner(voiceChannelId)
            : null;
        const targetClient = sessionOwner ? coordinator.getClient(sessionOwner) || client : client;
        const targetRiffy = targetClient.riffy || client.riffy;
        const player = targetRiffy?.players?.get(guildId) || null;

        // Parse command name and raw tokens
        const invoked = String(
            interaction.matchedAlias || interaction.commandName || ""
        ).toLowerCase();
        let tokens = Array.isArray(interaction.args) ? [...interaction.args] : [];

        // Resolve slash subcommands and fused prefix aliases.
        let mode = !interaction.message
            ? interaction.options?.getSubcommand?.(false)?.toLowerCase() || null
            : null;
        if (!["allow", "deny", "reset"].includes(mode)) mode = null;
        const fusedAlias = invoked.replace(/\s+/g, "");
        if (
            fusedAlias === "permissionsallowall" ||
            fusedAlias === "permissionallowall" ||
            fusedAlias === "allowallpermissions"
        ) {
            mode = "allow all";
        } else if (
            fusedAlias === "permissionsdenyall" ||
            fusedAlias === "permissiondenyall" ||
            fusedAlias === "denyallpermissions" ||
            fusedAlias === "permissionsremoveall" ||
            fusedAlias === "permissionremoveall" ||
            fusedAlias === "removeallpermissions"
        ) {
            mode = "deny all";
        } else if (
            fusedAlias === "permissionsreset" ||
            fusedAlias === "permissionreset" ||
            fusedAlias === "resetpermissions"
        ) {
            mode = "reset";
        } else if (
            fusedAlias === "permissionsallow" ||
            fusedAlias === "permissionallow" ||
            fusedAlias === "allowpermission" ||
            fusedAlias === "permissionsadd" ||
            fusedAlias === "permissionadd" ||
            fusedAlias === "addpermission"
        ) {
            mode = "allow";
        } else if (
            fusedAlias === "permissionsdeny" ||
            fusedAlias === "permissiondeny" ||
            fusedAlias === "denypermission" ||
            fusedAlias === "permissionsremove" ||
            fusedAlias === "permissionremove" ||
            fusedAlias === "removepermission"
        ) {
            mode = "deny";
        }

        // Determine mode from tokens if not determined by command name
        if (!mode && tokens.length > 0) {
            const first = tokens[0].toLowerCase();
            const second = (tokens[1] || "").toLowerCase();

            if (first === "allow" && second === "all") {
                mode = "allow all";
                tokens.splice(0, 2);
            } else if ((first === "deny" || first === "remove") && second === "all") {
                mode = "deny all";
                tokens.splice(0, 2);
            } else if (first === "allow" || first === "add") {
                mode = "allow";
                tokens.shift();
            } else if (first === "deny" || first === "remove") {
                mode = "deny";
                tokens.shift();
            } else if (first === "reset") {
                mode = "reset";
                tokens.shift();
            } else if (first === "list" || first === "view") {
                mode = "view";
                tokens.shift();
            }
        }

        // Default to view if no action mode was specified
        if (!mode) {
            mode = "view";
        }
        if (mode === "allow all" || mode === "deny all") {
            if (tokens[0]?.toLowerCase() === mode.split(" ")[0]) {
                tokens.shift();
                if (tokens[0]?.toLowerCase() === "all") tokens.shift();
            }
        }

        // Extract scope (--server, --self, --session)
        let scope = parseScope(tokens);
        if (interaction.options?.getString?.("scope")) {
            scope = interaction.options.getString("scope").toLowerCase();
        }

        // Parse target
        const target = parseTarget(
            interaction,
            tokens,
            mode === "view" ? "everyone" : null
        );

        // Parse permission (for allow / deny)
        let rawPerm = interaction.options?.getString?.("permission") || null;
        if (!rawPerm && tokens.length > 0) {
            rawPerm = tokens.join(" ").trim();
        }
        if (target?.type === "invalid-user") {
            return replyInvalidUser(interaction, target.input);
        }
        if (target?.type === "all" && mode !== "reset") {
            return replyUsage(
                interaction,
                mode === "allow all"
                    ? "permissions allow all"
                    : mode === "deny all"
                      ? "permissions deny all"
                      : mode === "allow" || mode === "deny"
                        ? `permission ${mode}`
                        : "permissions"
            );
        }
        if (
            ["allow", "deny", "allow all", "deny all", "reset"].includes(mode) &&
            !target
        ) {
            const usageNames = {
                "allow all": "permissions allow all",
                "deny all": "permissions deny all",
            };
            return replyUsage(
                interaction,
                usageNames[mode] || `permission ${mode}`
            );
        }
        if ((mode === "allow" || mode === "deny") && !rawPerm) {
            return replyUsage(interaction, `permission ${mode}`);
        }
        const normalizedPermission =
            mode === "allow" || mode === "deny"
                ? normalizePermission(rawPerm)
                : null;
        if (
            (mode === "allow" || mode === "deny") &&
            !normalizedPermission
        ) {
            return replyInvalidPermission(interaction, rawPerm);
        }

        // --- AUTHORIZATION CHECK ---
        if (["allow", "deny", "allow all", "deny all", "reset"].includes(mode)) {
            if (
                !voiceChannelId ||
                !isSessionOwnerOrDj(
                    interaction.member,
                    player,
                    guildData
                )
            ) {
                return interaction.reply({
                    content: "❌ Only the active session owner or DJ can change music permissions. An active Euphie session is required; server admin status does not grant access.",
                    flags: MessageFlags.Ephemeral,
                });
            }
        }

        // --- EXECUTE SUBCOMMANDS ---

        // 1. ALLOW ALL
        if (mode === "allow all") {
            await grantPermission(guildId, target, "all", scope, interaction.user.id, voiceChannelId);
            const embed = new EmbedBuilder()
                .setColor(0x00FF00)
                .setDescription("Permissions have been updated");
            return interaction.reply({ embeds: [embed] });
        }

        // 2. DENY ALL
        if (mode === "deny all") {
            await denyPermission(guildId, target, "all", scope, interaction.user.id, voiceChannelId);
            const embed = new EmbedBuilder()
                .setColor(0x00FF00)
                .setDescription("Permissions have been updated");
            return interaction.reply({ embeds: [embed] });
        }

        // 3. RESET
        if (mode === "reset") {
            await resetPermissions(guildId, target, scope, interaction.user.id, voiceChannelId);
            const embed = new EmbedBuilder()
                .setColor(0x00FF00)
                .setDescription("Permissions have been updated");
            return interaction.reply({ embeds: [embed] });
        }

        // 4. ALLOW A SPECIFIC PERMISSION
        if (mode === "allow") {
            await grantPermission(
                guildId,
                target,
                normalizedPermission,
                scope,
                interaction.user.id,
                voiceChannelId
            );
            const embed = new EmbedBuilder()
                .setColor(0x00FF00)
                .setDescription("Permissions have been updated");
            return interaction.reply({ embeds: [embed] });
        }

        // 5. DENY A SPECIFIC PERMISSION
        if (mode === "deny") {
            await denyPermission(
                guildId,
                target,
                normalizedPermission,
                scope,
                interaction.user.id,
                voiceChannelId
            );
            const embed = new EmbedBuilder()
                .setColor(0x00FF00)
                .setDescription("Permissions have been updated");
            return interaction.reply({ embeds: [embed] });
        }

        // 6. VIEW PERMISSIONS (permissions / permissions @user / permissions everyone / permissions --server / permissions --self)
        if (mode === "view") {
            const targetDisplay = formatTargetDisplay(target);
            const isSelf = scope === "self";
            const targetId = target ? String(target.id) : "everyone";
            const isTargetEveryone = targetId === "everyone";

            let userData = null;
            if (isSelf) {
                userData = await getUserData(interaction.user.id);
            }

            const store = scope === "server"
                ? guildData.serverPermissions
                : voiceChannelId
                    ? guildData.sessionPermissionsByChannel?.[voiceChannelId] || guildData.sessionPermissions
                    : guildData.sessionPermissions;
            const allows = store?.allows || {};
            const denies = store?.denies || {};
            const allowEveryone = store?.allowEveryone || [];
            const denyEveryone = store?.denyEveryone || [];

            // Check member status if viewing a user in a session
            const memberObj = target.type === "user" ? interaction.guild?.members?.cache?.get(targetId) : null;
            const isUserDj = memberObj ? isDj(memberObj, player, guildData) : false;

            const lines = ALL_PERMISSIONS.map((permName) => {
                const info = AVAILABLE_PERMISSIONS[permName];
                let isAllowed = false;

                if (isSelf && userData?.selfPermissions) {
                    if (userData.selfPermissions.allows?.includes(permName)) isAllowed = true;
                    if (userData.selfPermissions.denies?.includes(permName)) isAllowed = false;
                } else if (scope === "session" && isUserDj) {
                    isAllowed = true;
                } else {
                    if (isTargetEveryone) {
                        if (denyEveryone.includes(permName)) isAllowed = false;
                        else if (allowEveryone.includes(permName)) isAllowed = true;
                        else if (permName === "add track" || permName === "add playlist") isAllowed = true;
                        else isAllowed = false;
                    } else {
                        const isRoleTarget = target.type === "role";
                        const roleIds = isRoleTarget
                            ? [targetId]
                            : Array.from(memberObj?.roles?.cache?.keys?.() || []);
                        const deniedIds = denies[permName] || [];
                        const allowedIds = allows[permName] || [];
                        const userDenied = !isRoleTarget && deniedIds.includes(targetId);
                        const userAllowed = !isRoleTarget && allowedIds.includes(targetId);
                        const roleDenied = roleIds.some((roleId) => deniedIds.includes(roleId));
                        const roleAllowed = roleIds.some((roleId) => allowedIds.includes(roleId));

                        if (userDenied) isAllowed = false;
                        else if (userAllowed) isAllowed = true;
                        else if (roleDenied) isAllowed = false;
                        else if (roleAllowed) isAllowed = true;
                        else if (denyEveryone.includes(permName)) isAllowed = false;
                        else if (allowEveryone.includes(permName)) isAllowed = true;
                        else if (permName === "add track" || permName === "add playlist") isAllowed = true;
                        else isAllowed = false;
                    }
                }

                const icon = isAllowed ? "✅" : "❌";
                return `${icon} **${info.name}** — ${info.description}`;
            });

            const embed = new EmbedBuilder()
                .setColor(0x5865F2)
                .setTitle(
                    `🔐 Permissions • ${targetDisplay} (${scope})`
                )
                .setDescription(lines.join("\n"))
                .setFooter({
                    text: `Usage: ${prefix}permission allow ${targetDisplay === "everyone" ? "everyone" : "@user"} <permission>`,
                });

            return interaction.reply({ embeds: [embed] });
        }
    },
};
