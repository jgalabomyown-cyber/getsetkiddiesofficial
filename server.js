import express from "express";
import bodyParser from "body-parser";
import cors from "cors";
import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";
import session from "express-session";
import db from "./db/connection.js"; // ✅ unified PostgreSQL connection
import parentRoutes from "./api/parents.js";
import childRoutes from "./api/children.js";
import locationRoutes from "./api/locations.js";
import geofenceRoutes from "./api/geofence.js";
import expressListEndpoints from "express-list-endpoints";

dotenv.config();

const app = express();
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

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
      secure: false, // use true only if HTTPS
      httpOnly: true,
      maxAge: 1000 * 60 * 60, // 1 hour
    },
  })
);

// ✅ Routes
console.log("✅ Children route module loaded:", !!childRoutes);
app.use("/api/parents", parentRoutes);
app.use("/api/children", childRoutes);
app.use("/api/locations", locationRoutes);
app.use("/api/geofence", geofenceRoutes);

// ✅ Test database connection (only runs when visiting /test-db)
app.get("/test-db", async (req, res) => {
  try {
    const result = await db.query("SELECT NOW()");
    res.json({ connected: true, time: result.rows[0] });
  } catch (err) {
    console.error(err);
    res.status(500).send("Database connection error");
  }
});

// ✅ View routes
app.get("/", (req, res) =>
  res.render("pages/index", { title: "Child Tracker" })
);

app.get("/login", (req, res) => res.render("pages/login"));

app.get("/register", (req, res) => {
  res.render("pages/register", { title: "Parent Registration" });
});

app.get("/dashboard", async (req, res) => {
  if (!req.session.parent) return res.redirect("/login");

  const parentId = req.session.parent.id;

  const sql = `
    SELECT rc.id, rc.firstname, rc.lastname, rc.child_age, rc.child_gender, rc.date_registered,
           l.latitude, l.longitude, l.readable_address, l.date_time as last_location_time
    FROM registered_children rc
    LEFT JOIN locations l ON rc.id = l.child_id
    WHERE rc.parent_id = $1
    ORDER BY rc.id, l.date_time DESC
  `;

  try {
    const { rows: results } = await db.query(sql, [parentId]);
    const childrenMap = new Map();

    results.forEach(row => {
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

    const childrenWithGeofence = Array.from(childrenMap.values()).map(async child => {
      const safezoneSql = `
        SELECT geofence_lat, geofence_lng, geofence_radius
        FROM registered_children
        WHERE id = $1
      `;
      const { rows: safezoneResults } = await db.query(safezoneSql, [child.id]);

      if (safezoneResults.length > 0 && safezoneResults[0].geofence_lat) {
        const geo = safezoneResults[0];
        const presets = {
          "10.7147,122.5621": "University of Iloilo",
          "10.8322,122.4156": "Tubungan Public Market",
          "10.7833,122.3833": "Leon Public Market",
        };
        const coordKey = `${parseFloat(geo.geofence_lat).toFixed(4)},${parseFloat(geo.geofence_lng).toFixed(4)}`;
        const locationName = presets[coordKey];
        child.safezone = locationName
          ? `${locationName} (${geo.geofence_radius}m radius)`
          : `Custom Location (${geo.geofence_radius}m radius)`;
      } else {
        child.safezone = "Not set";
      }
      return child;
    });

    const finalChildren = await Promise.all(childrenWithGeofence);
    res.render("pages/dashboard", {
      title: "Get Set Kiddies",
      parent: req.session.parent,
      children: finalChildren,
    });
  } catch (err) {
    console.error("Error fetching dashboard data:", err);
    res.status(500).send("Database error");
  }
});

// ... (other routes like /track-child, /profile, etc., can remain as-is but replace "?" with "$1")

// ✅ Start server
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`🚀 Server running at http://localhost:${PORT}`);
  const routes = expressListEndpoints(app);
  routes.forEach(r =>
    console.log(`Route: ${r.path} → [${r.methods.join(", ")}]`)
  );
});
