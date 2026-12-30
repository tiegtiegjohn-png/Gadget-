import express, { type Express } from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import pinoHttp from "pino-http";
import router from "./routes";
import healthRouter from "./routes/health";
import { logger } from "./lib/logger";

const app: Express = express();

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use("/api", healthRouter);
// The storefront reaches the API through the web service on its own origin, so
// cross-origin access stays off unless origins are listed in CORS_ORIGINS.
const corsOrigins = (process.env.CORS_ORIGINS ?? "")
  .split(",")
  .map((origin) => origin.trim().replace(/\/$/, ""))
  .filter(Boolean);
app.use(cors({
  credentials: true,
  origin: corsOrigins.length ? corsOrigins : process.env.NODE_ENV !== "production",
}));
app.use(cookieParser());
app.use(express.json());

app.use("/api", router);

export default app;
