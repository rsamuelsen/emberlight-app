local _, E = ...
-- When guildmates were last in game, for the officers' activity overview (0.8.15, the owner's
-- decision, 18 November 2026; in-game "last online" allowed since 2 November). The guild window
-- already shows every member who is online and how long others have been offline ("3 days"); the
-- addon notes that, to the hour, in EmberlightDB.localData.guildSeen. The member's Emberlight
-- Companion uploads it after the game closes, and the website counts it as a sign of life.
--
-- Since 1.0.8 the level each character has in the guild window is noted too (the owner's request,
-- 21 December 2026), so the website can show who is level appropriate for questing and dungeons;
-- kept apart in guildSeen.levels, so an older Companion still reads the times as before.
--
-- Only character names, times and levels. Notes, zones and anything else in the guild list are
-- never read, and nothing is sent to other players. The guild window is read at most every few
-- minutes, and only what the game already shows the player.
local G = {}
E.GuildSeen = G
-- Characters kept, and how long one the list no longer shows is remembered.
G.keep = 1500
G.forget = 90 * 86400
-- How often the list is read while the game keeps saying it changed.
G.every = 300

local HOUR = 3600
local function toHour(t) return math.floor(t / HOUR) * HOUR end

local function db()
    local d = E.Store.db and E.Store.db.localData
    if not d then return nil end
    d.guildSeen = type(d.guildSeen) == "table" and d.guildSeen or {}
    local s = d.guildSeen
    s.characters = type(s.characters) == "table" and s.characters or {}
    s.levels = type(s.levels) == "table" and s.levels or {}
    return s
end

-- "Offline for 3 days" as the game gives it, in hours. Months and years are rough in the game too.
local function hoursAway(year, month, day, hour)
    return (tonumber(year) or 0) * 8760 + (tonumber(month) or 0) * 730 + (tonumber(day) or 0) * 24 + (tonumber(hour) or 0)
end

-- The highest character level any WoW version has; anything outside 1 to this is not a level.
G.maxLevel = 80

-- Everyone the guild list shows now: identity -> last time in game, to the hour, and identity ->
-- level as the list shows it. Nil outside a guild.
function G.Read(now)
    if not IsInGuild or not IsInGuild() or not GetNumGuildMembers or not GetGuildRosterInfo then return nil end
    now = now or E.Client.Now()
    local seen, levels = {}, {}
    for i = 1, math.min(tonumber((GetNumGuildMembers())) or 0, 2000) do
        local name, _, _, level, _, _, _, _, online = GetGuildRosterInfo(i)
        local key = type(name) == "string" and E.Client.Canonical(name)
        if key then
            level = tonumber(level)
            if level and level >= 1 and level <= G.maxLevel and level == math.floor(level) then levels[key] = level end
            if online then
                seen[key] = toHour(now)
            elseif GetGuildRosterLastOnline then
                local year, month, day, hour = GetGuildRosterLastOnline(i)
                -- Nothing at all means the game does not know; it is left out rather than guessed.
                if year or month or day or hour then seen[key] = toHour(now - hoursAway(year, month, day, hour) * HOUR) end
            end
        end
    end
    return seen, levels
end

-- Keeps the newest time for each character, and the level the list shows now. One the list no
-- longer shows (offline members hidden in the guild window, or someone who left) keeps its last
-- time and level until it is old.
function G.Save(seen, now, levels)
    local s = db()
    if not s or not seen then return end
    now = now or E.Client.Now()
    local all = s.characters
    for key, at in pairs(seen) do
        if type(at) == "number" and at <= now and (type(all[key]) ~= "number" or all[key] < at) then all[key] = at end
    end
    for key, level in pairs(levels or {}) do
        if type(level) == "number" then s.levels[key] = level end
    end
    local count = 0
    for key, at in pairs(all) do
        if type(at) ~= "number" or at < now - G.forget then all[key] = nil else count = count + 1 end
    end
    -- Too many (a damaged file): drop the oldest.
    while count > G.keep do
        local oldest, when
        for key, at in pairs(all) do if not when or at < when then oldest, when = key, at end end
        all[oldest] = nil
        count = count - 1
    end
    -- A level is kept only for a character that still has a time.
    for key in pairs(s.levels) do
        if all[key] == nil then s.levels[key] = nil end
    end
    s.at = now
end

function G.Start()
    if G.frame or not CreateFrame then return end
    local frame = CreateFrame("Frame")
    G.frame = frame
    local last = 0
    pcall(frame.RegisterEvent, frame, "GUILD_ROSTER_UPDATE")
    frame:SetScript("OnEvent", function()
        local now = E.Client.Now()
        if now - last < G.every then return end
        last = now
        pcall(function()
            local seen, levels = G.Read(now)
            G.Save(seen, now, levels)
        end)
    end)
end
