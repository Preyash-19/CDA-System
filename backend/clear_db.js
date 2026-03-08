const db = require('./models/db');

async function clearDatabase() {
    try {
        console.log("Clearing sensor data...");
        await db.query("DELETE FROM sensor_data");

        console.log("Clearing alerts...");
        await db.query("DELETE FROM alerts");

        console.log("Clearing channels...");
        await db.query("DELETE FROM channels");

        console.log("Database cleared successfully!");
        process.exit(0);
    } catch (err) {
        console.error("Error clearing database:", err);
        process.exit(1);
    }
}

clearDatabase();
