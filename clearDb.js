require('dotenv').config();
const { Pool } = require('pg');

const pool = new Pool({
    user: process.env.DB_USER,
    host: process.env.DB_HOST,
    database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD,
    port: process.env.DB_PORT,
});

async function clearDB() {
    try {
        console.log("Truncating working tables...");
        await pool.query('TRUNCATE TABLE sensor_data CASCADE');
        await pool.query('TRUNCATE TABLE alerts CASCADE');
        await pool.query('TRUNCATE TABLE system_states CASCADE');
        // Truncate channels and restart identity so new channels start at ID 1
        await pool.query('TRUNCATE TABLE channels RESTART IDENTITY CASCADE');
        console.log("Tables truncated. Base DB state ready for dynamic channels.");
    } catch (err) {
        console.error("Error clearing DB:", err);
    } finally {
        await pool.end();
    }
}

clearDB();
