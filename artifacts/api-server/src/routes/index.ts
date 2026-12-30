import { Router, type IRouter } from "express";
import authRouter from "./auth";
import storeRouter from "./store";

const router: IRouter = Router();

router.use(authRouter);
router.use(storeRouter);

export default router;
