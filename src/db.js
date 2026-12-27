const pg = require("pg");

// Connection settings come from the standard PG* environment variables
const pool = new pg.Pool();
// Without a handler, a dropped idle connection would crash the whole process
pool.on("error", e => console.error("Postgres connection error:", e.message));

async function init() {
    const { rows } = await pool.query("SELECT to_regclass('cordml_channels') AS name");
    if(rows[0].name) return;
    console.log("Creating the cordml_channels table...");
    await pool.query(`CREATE TABLE cordml_channels (
        channel_snowflake TEXT PRIMARY KEY,
        added_by TEXT NOT NULL,
        guild_snowflake TEXT NOT NULL
    )`);
}

// Returns the Set of channel IDs that are registered as pages
async function getPages() {
    const { rows } = await pool.query("SELECT DISTINCT channel_snowflake FROM cordml_channels");
    return new Set(rows.map(row => String(row.channel_snowflake)));
}

async function addPage(channelId, userId, guildId) {
    await pool.query("INSERT INTO cordml_channels (channel_snowflake, added_by, guild_snowflake) VALUES ($1,$2,$3)", [channelId, userId, guildId]);
}

async function removePage(channelId) {
    const { rowCount } = await pool.query("DELETE FROM cordml_channels WHERE channel_snowflake = $1", [channelId]);
    return rowCount > 0;
}

async function removeGuild(guildId) {
    await pool.query("DELETE FROM cordml_channels WHERE guild_snowflake = $1", [guildId]);
}

module.exports = { init, getPages, addPage, removePage, removeGuild, close: () => pool.end() };
