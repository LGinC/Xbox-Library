import { expect, test } from "nsh/test";
import { Storage } from "nsh";
import { Library } from "xbox-native";
import { state, subscribe } from "../src/core/state";
import { openPlay, playTarget, sessionEpoch } from "../src/store";

const backup = (xuid: string) => JSON.stringify({ app: "xbox-metacritic", format: 1, data: {
  account: { xuid }, games: [], settings: { online: true },
} });

test("streaming target survives preferences but clears with online, session, or account changes", async () => {
  await Storage.setItem("test.redb", "memory");
  await Library.restore(backup("11111111111"));
  await subscribe();
  expect(state().accountId).toBe("11111111111");
  expect(state().settings.online).toBe(true);

  openPlay("cloud", "9NBLGGH4NNS1");
  const target = playTarget();
  expect(target).toEqual({ mode: "cloud", productId: "9NBLGGH4NNS1" });

  await Library.preference("streamRegion", "WESTEUROPE");
  expect(state().settings.streamRegion).toBe("WESTEUROPE");
  expect(playTarget()).toBe(target);

  await Library.preference("rule", false);
  expect(state().settings.rule).toBe(false);
  expect(playTarget()).toBe(target);
  await Library.preference("statsScope", "owned");
  expect(state().statsScope).toBe("owned");
  expect(playTarget()).toBe(target);

  await Library.preference("online", false);
  expect(state().settings.online).toBe(false);
  expect(playTarget()).toBe(null);

  await Library.preference("online", true);
  openPlay("console");
  expect(playTarget()?.mode).toBe("console");
  sessionEpoch.set(sessionEpoch() + 1);
  expect(playTarget()).toBe(null);

  openPlay("cloud", "9NBLGGH4NNS1");
  expect(playTarget()?.mode).toBe("cloud");
  await Library.restore(backup("22222222222"));
  expect(state().accountId).toBe("22222222222");
  expect(state().settings.online).toBe(true);
  expect(playTarget()).toBe(null);
});
