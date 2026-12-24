import { mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Library, Xbox } from "xbox-native";

function App() {
  const state = signal("loading");
  const logout = signal("");
  Library.observe().then(() => state.set("ready"));

  function connect() {
    state.set("connecting");
    Xbox.connect(url => {
      if (url) Xbox.submit(JSON.stringify({ access_token: "msa-access", refresh_token: "msa-refresh" }));
    }).then(() => state.set("connected"), e => state.set(e instanceof Error ? e.message : String(e)));
  }

  return <View>
    <Text>{state()}</Text>
    <Text>{logout()}</Text>
    <Button testID="connect" onPress={connect}><Text>Connect</Text></Button>
    <Button testID="cancel" onPress={() => Xbox.cancel()}><Text>Cancel</Text></Button>
    <Button testID="logout" onPress={() => Xbox.logout().then(() => logout.set("signed out"))}><Text>Logout</Text></Button>
  </View>;
}

mount(App);
