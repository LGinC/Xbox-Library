import { effect } from "nsh";
import { loginUrl, navigateLogin } from "../../src/store";
import "../../App";

effect(() => {
  const url = loginUrl();
  if (!url) return;
  const state = /[?&]state=([^&]+)/.exec(url)?.[1];
  const redirect = /[?&]redirect_uri=([^&]+)/.exec(url)?.[1];
  if (!state || !redirect || !url.includes("code_challenge_method=S256")) throw new Error("Missing PKCE parameters");
  queueMicrotask(() => navigateLogin(decodeURIComponent(redirect) + "?state=" + state + "&code=mock-code"));
});
