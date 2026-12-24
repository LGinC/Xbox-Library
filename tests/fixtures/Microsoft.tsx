import { effect } from "nsh";
import { SIGN_IN } from "../../src/core/urls";
import { captureSession, loginUrl } from "../../src/store";
import "../../App";

const session = {
  xbl: { token: "live-token", userHash: "live" },
  mp: { token: "store-token", userHash: "store" },
  xuid: "456",
  gamertag: "Player",
  expiration: "2099-01-01T00:00:00Z",
};

effect(() => {
  if (!loginUrl().includes(SIGN_IN)) return;
  queueMicrotask(() => captureSession(JSON.stringify(session)));
});
