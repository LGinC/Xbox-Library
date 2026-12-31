import { mount, signal, View } from "nsh";
import { Action, Sheet } from "../../src/ui/controls";

function App() {
  const open = signal(false);
  return <View class="flex-1 p-4 gap-3">
    <View style={{ width: 180 }}>
      <Action id="long-action" label="A very long translated action label that needs multiple lines" tap={() => {}} />
    </View>
    <Action id="open-sheet" label="Open sheet" tap={() => open.set(true)} />
    <Sheet open={open()} title="A very long translated dialog title that needs multiple lines" close={() => open.set(false)} />
  </View>;
}

mount(App);
