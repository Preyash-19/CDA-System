require('dotenv').config();
const { Pool } = require('pg');

const pool = new Pool({
    user: process.env.DB_USER,
    host: process.env.DB_HOST,
    database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD,
    port: process.env.DB_PORT,
});

async function migrateDb() {
    try {
        console.log("Adding Phase 4 columns to channels table...");

        // Add new columns. Use IF NOT EXISTS equivalent logic
        try {
            await pool.query(`ALTER TABLE channels ADD COLUMN com_port VARCHAR(20) DEFAULT 'COM3'`);
            console.log("Added com_port column.");
        } catch (e) { console.log(e.message) }

        try {
            await pool.query(`ALTER TABLE channels ADD COLUMN baud_rate INTEGER DEFAULT 9600`);
            console.log("Added baud_rate column.");
        } catch (e) { console.log(e.message) }

        try {
            await pool.query(`ALTER TABLE channels ADD COLUMN status VARCHAR(20) DEFAULT 'IDLE'`);
            console.log("Added status column.");
        } catch (e) { console.log(e.message) }

        // We also need to add these to the schema file for fresh installs
        console.log("Migration complete.");
    } catch (err) {
        console.error("Migration Error:", err);
    } finally {
        await pool.end();
    }
}

migrateDb();
