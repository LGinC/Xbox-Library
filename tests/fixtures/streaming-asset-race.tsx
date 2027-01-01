import { cleanup, mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { ready, subscribe } from "../../src/core/state";
import { Play } from "../../src/pages/Play";
import betterXcloudAsset from "../../src/assets/better-xcloud.user.js?url";

function Fixture() {
  const requests = signal(0);
  const rejected = signal(false);
  const originalFetch = globalThis.fetch;
  const pending: { resolve: (value: Response | PromiseLike<Response>) => void; reject: (reason?: unknown) => void }[] = [];
  const interceptedFetch: typeof fetch = (input, init) => {
    if (input !== betterXcloudAsset) return originalFetch(input, init);
    return new Promise<Response>((resolve, reject) => {
      pending.push({ resolve, reject });
      requests.set(pending.length);
    });
  };
  globalThis.fetch = interceptedFetch;
  cleanup(() => { if (globalThis.fetch === interceptedFetch) globalThis.fetch = originalFetch; });
  void subscribe();

  return <View class="flex-1">
    <View class="flex-row gap-1">
      <Text testID="fixture-requests">{String(requests())}</Text>
      <Text testID="fixture-rejected">{rejected() ? "rejected" : "waiting"}</Text>
      <Button testID="fixture-resolve-second" onPress={() => pending[1]?.resolve(originalFetch(betterXcloudAsset))}><Text>Resolve second</Text></Button>
      <Button testID="fixture-reject-first" onPress={() => {
        pending[0]?.reject(new Error("stale asset request"));
        queueMicrotask(() => rejected.set(true));
      }}><Text>Reject first</Text></Button>
    </View>
    {ready() && <Play target={{ mode: "cloud" }} close={() => {}} />}
  </View>;
}

mount(Fixture);
