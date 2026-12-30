import { Router, type IRouter } from "express";
import storeRouter from "./store";

const router: IRouter = Router();

router.use(storeRouter);

export default router;
