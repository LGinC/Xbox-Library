import { effect } from "nsh";
import { SIGN_IN } from "../../src/core/urls";
import { captureSession, loginUrl } from "../../src/store";
import "../../App";

effect(() => {
  if (!loginUrl().includes(SIGN_IN)) return;
  queueMicrotask(() => captureSession(JSON.stringify({
    access_token: "msa-access",
    refresh_token: "msa-refresh",
  })));
});
