import { effect } from "nsh";
import { SIGN_IN } from "../../src/core/urls";
import { captureSession, loginUrl } from "../../src/store";
import "../../App";

let round = 0;
const session = {
  xbl: { token: "live-ticket", userHash: "live" },
  xuid: "42",
  gamertag: "Player",
  expiration: "2099-01-01T00:00:00Z",
};

effect(() => {
  if (!loginUrl().includes(SIGN_IN)) return;
  const mp = ++round > 1 ? { token: "store-ticket", userHash: "store" } : null;
  queueMicrotask(() => captureSession(JSON.stringify({ ...session, mp })));
});
