import { Catalog } from "xbox-native";

let nextRequest = 0;

export async function catalogRequest<T>(signal: AbortSignal, load: (token: number) => Promise<T>) {
  if (signal.aborted) throw new Error("Catalog request cancelled");
  const token = ++nextRequest;
  const cancel = () => { void Catalog.cancel(token); };
  signal.addEventListener("abort", cancel);
  try { return await load(token); }
  finally { signal.removeEventListener("abort", cancel); }
}
