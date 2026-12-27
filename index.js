require("dotenv").config();

const express = require("express");
const rootRouter = require("./src/routes/rootRouter");
const { resolveJwtSecret } = require("./src/lib/common");

const cors = require("cors");

const isProduction = process.env.NODE_ENV === "production";

function resolveCorsOrigin() {
  const raw = process.env.CORS_ORIGIN?.trim();
  if (raw) {
    if (raw === "*") return "*";
    return raw
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean);
  }
  if (isProduction) {
    throw new Error(
      "CORS_ORIGIN must be set in production (comma-separated allowed origins)",
    );
  }
  return "*";
}

resolveJwtSecret();
const corsOrigin = resolveCorsOrigin();

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(
  cors({
    origin: corsOrigin,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  }),
);

// mount API at /api
app.use("/api", rootRouter);

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
