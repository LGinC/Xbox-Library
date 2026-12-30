macro_rules! url {
    (play $($path:literal)*) => {
        concat!("https://play.xbox.com", $($path)*)
    };
    (xbox $($path:literal)*) => {
        concat!("https://www.xbox.com", $($path)*)
    };
    (titlehub $($path:literal)*) => {
        concat!("https://titlehub.xboxlive.com", $($path)*)
    };
    (catalog $($path:literal)*) => {
        concat!("https://displaycatalog.mp.microsoft.com/v7.0", $($path)*)
    };
    (collections $($path:literal)*) => {
        concat!("https://collections.mp.microsoft.com/v7.0", $($path)*)
    };
    (orders $port:literal) => {
        concat!("https://purchase.mp.microsoft.com", $port, "/v7.0/users/me/orders")
    };
    (mc $($path:literal)*) => {
        concat!("https://www.metacritic.com", $($path)*)
    };
    (mc_api $($path:literal)*) => {
        concat!(
            "https://backend.metacritic.com/composer/metacritic/pages/",
            $($path)*
        )
    };
    (hltb $($path:literal)*) => {
        concat!("https://howlongtobeat.com", $($path)*)
    };
}

pub(crate) const PLAY: &str = url!(play);
pub(crate) const PLAY_REFERER: &str = url!(play "/");
pub(crate) const LIVE_CLIENT: &str = "1f907974-e22b-4810-a9de-d9647380c97e";
pub(crate) const LIVE_SCOPE: &str = "XboxLive.signin offline_access";
pub(crate) const DEVICE_CODE: &str =
    "https://login.microsoftonline.com/consumers/oauth2/v2.0/devicecode";
pub(crate) const LIVE_TOKEN: &str = "https://login.microsoftonline.com/consumers/oauth2/v2.0/token";
pub(crate) const USER_AUTH: &str = "https://user.auth.xboxlive.com/user/authenticate";
pub(crate) const XSTS: &str = "https://xsts.auth.xboxlive.com/xsts/authorize";
pub(crate) const XBL: &str = "http://xboxlive.com";
pub(crate) const MP: &str = "http://mp.microsoft.com/";

pub(crate) const TITLEHUB: &str = url!(titlehub);
pub(crate) const ACHIEVEMENTS: &str = "https://achievements.xboxlive.com";
pub(crate) const TRUE_ACHIEVEMENTS: &str = "https://www.trueachievements.com";
pub(crate) const USERSTATS_BATCH: &str = "https://userstats.xboxlive.com/batch";
pub(crate) const PRODUCT_ACTIONS: &str =
    "https://emerald.xboxservices.com/xboxcomfd/productActions/";
pub(crate) const DISPLAY_CATALOG: &str = url!(catalog);
pub(crate) const COLLECTIONS_QUERY: &str = url!(collections "/collections/query");
pub(crate) const ORDERS: &str = url!(orders "");
pub(crate) const ORDERS_WITH_PORT: &str = url!(orders ":443");

pub(crate) const MC_API: &str = url!(mc_api);
pub(crate) const MC_GAME: &str = url!(mc "/game/");
pub(crate) const MC_IMAGE: &str = url!(mc "/a/img/catalog");

pub(crate) const HLTB: &str = url!(hltb);
pub(crate) const HLTB_REFERER: &str = url!(hltb "/");
pub(crate) const HLTB_SEARCH: &str = url!(hltb "/api/search/site");
