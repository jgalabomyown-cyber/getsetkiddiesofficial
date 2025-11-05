import express from "express";
import bodyParser from "body-parser";
import cors from "cors";
import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";
import session from "express-session";
import expressListEndpoints from "express-list-endpoints";
import mysql from "mysql2/promise";
import pkg from "pg";

import parentRoutes from "./api/parents.js";
import childRoutes from "./api/children.js";
import locationRoutes from "./api/locations.js";
import geofenceRoutes from "./api/geofence.js";

dotenv.config();

const app = express();
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// 🔹 Detect Environment and Choose DB
let db;
if (process.env.RENDER === "true" || process.env.DATABASE_URL) {
  // ✅ PostgreSQL for Render
  const { Pool } = pkg;
  db = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false },
  });
  console.log("✅ Connected to PostgreSQL (Render)");
} else {
  // ✅ MySQL for local development
  db = await mysql.createPool({
    host: process.env.DB_HOST || "localhost",
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "child_tracker",
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
  });
  console.log("✅ Connected to MySQL (Local)");
}

// 🔄 Keep connection alive (important for Render)
setInterval(async () => {
  try {
    if (db.query) await db.query("SELECT 1");
  } catch (err) {
    console.warn("⚠️ Keep-alive query failed:", err.message);
  }
}, 60000);

// ✅ Middleware setup
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cors());
app.use(bodyParser.json());
app.use(express.static(path.join(__dirname, "public")));
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));

// ✅ Sessions
app.use(
  session({
    secret: process.env.SESSION_SECRET || "supersecretkey",
    resave: false,
    saveUninitialized: false,
    cookie: {
      secure: false,
      httpOnly: true,
      maxAge: 1000 * 60 * 60, // 1 hour
    },
  })
);

// ✅ API Routes
app.use("/api/parents", parentRoutes);
app.use("/api/children", childRoutes);
app.use("/api/locations", locationRoutes);
app.use("/api/geofence", geofenceRoutes);

// ✅ Test database connection
app.get("/test-db", async (req, res) => {
  try {
    if (process.env.RENDER === "true" || process.env.DATABASE_URL) {
      const result = await db.query("SELECT NOW()");
      res.json({ connected: true, time: result.rows[0] });
    } else {
      const [rows] = await db.query("SELECT NOW()");
      res.json({ connected: true, time: rows[0] });
    }
  } catch (err) {
    console.error("❌ Database test failed:", err);
    res.status(500).send("Database connection error");
  }
});

// ✅ View routes
app.get("/", (req, res) =>
  res.render("pages/index", { title: "Child Tracker" })
);

app.get("/login", (req, res) => res.render("pages/login"));

app.get("/register", (req, res) =>
  res.render("pages/register", { title: "Parent Registration" })
);

// ✅ Dashboard
app.get("/dashboard", async (req, res) => {
  if (!req.session.parent) return res.redirect("/login");

  const parentId = req.session.parent.id;

  const sql = `
    SELECT rc.id, rc.firstname, rc.lastname, rc.child_age, rc.child_gender, rc.date_registered,
           l.latitude, l.longitude, l.readable_address, l.date_time as last_location_time
    FROM registered_children rc
    LEFT JOIN locations l ON rc.id = l.child_id
    WHERE rc.parent_id = ${process.env.RENDER ? "$1" : "?"}
    ORDER BY rc.id, l.date_time DESC
  `;

  try {
    const results = process.env.RENDER
      ? (await db.query(sql, [parentId])).rows
      : (await db.query(sql, [parentId]))[0];

    const childrenMap = new Map();

    results.forEach((row) => {
      if (!childrenMap.has(row.id)) {
        childrenMap.set(row.id, {
          id: row.id,
          firstname: row.firstname,
          lastname: row.lastname,
          child_age: row.child_age,
          child_gender: row.child_gender,
          date_registered: row.date_registered,
          current_location: null,
          safezone_location: row.readable_address || "Not set",
        });
      }
      if (row.latitude && row.longitude) {
        childrenMap.get(row.id).current_location =
          row.readable_address || `Lat: ${row.latitude}, Lng: ${row.longitude}`;
      }
    });

    const childrenWithGeofence = await Promise.all(
      Array.from(childrenMap.values()).map(async (child) => {
        const safezoneSql = `
          SELECT geofence_lat, geofence_lng, geofence_radius
          FROM registered_children
          WHERE id = ${process.env.RENDER ? "$1" : "?"}
        `;
        const result = process.env.RENDER
          ? await db.query(safezoneSql, [child.id])
          : await db.query(safezoneSql, [child.id]);

        const safezoneResults = process.env.RENDER
          ? result.rows
          : result[0];

        if (safezoneResults.length > 0 && safezoneResults[0].geofence_lat) {
          const geo = safezoneResults[0];
          const presets = {
            "10.7147,122.5621": "University of Iloilo",
            "10.8322,122.4156": "Tubungan Public Market",
            "10.7833,122.3833": "Leon Public Market",
          };
          const coordKey = `${parseFloat(geo.geofence_lat).toFixed(4)},${parseFloat(
            geo.geofence_lng
          ).toFixed(4)}`;
          const locationName = presets[coordKey];
          child.safezone = locationName
            ? `${locationName} (${geo.geofence_radius}m radius)`
            : `Custom Location (${geo.geofence_radius}m radius)`;
        } else {
          child.safezone = "Not set";
        }
        return child;
      })
    );

    res.render("pages/dashboard", {
      title: "Get Set Kiddies",
      parent: req.session.parent,
      children: childrenWithGeofence,
    });
  } catch (err) {
    console.error("❌ Error fetching dashboard data:", err);
    res.status(500).send("Database error");
  }
});

// ✅ Start server
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`🚀 Server running at http://localhost:${PORT}`);
  const routes = expressListEndpoints(app);
  routes.forEach((r) =>
    console.log(`Route: ${r.path} → [${r.methods.join(", ")}]`)
  );
});

export default db;
