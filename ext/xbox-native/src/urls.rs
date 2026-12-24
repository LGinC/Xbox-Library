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
    (userstats $($path:literal)*) => {
        concat!("https://userstats.xboxlive.com", $($path)*)
    };
    (catalog $($path:literal)*) => {
        concat!("https://displaycatalog.mp.microsoft.com/v7.0", $($path)*)
    };
    (collections $($path:literal)*) => {
        concat!("https://collections.mp.microsoft.com/v7.0", $($path)*)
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
// ponytail: Xbox Live public client. Switch to an Entra app + PKCE if Microsoft revokes it.
pub(crate) const LIVE_CLIENT: &str = "000000004C12AE6F";
pub(crate) const LIVE_SCOPE: &str = "service::user.auth.xboxlive.com::MBI_SSL";
pub(crate) const LIVE_TOKEN: &str = "https://login.live.com/oauth20_token.srf";
pub(crate) const USER_AUTH: &str = "https://user.auth.xboxlive.com/user/authenticate";
pub(crate) const XSTS: &str = "https://xsts.auth.xboxlive.com/xsts/authorize";
pub(crate) const XBL: &str = "http://xboxlive.com";
pub(crate) const MP: &str = "http://mp.microsoft.com/";
pub(crate) const SIGN_IN: &str = concat!(
    "https://login.live.com/oauth20_authorize.srf",
    "?client_id=000000004C12AE6F",
    "&response_type=token",
    "&redirect_uri=https%3A%2F%2Flogin.live.com%2Foauth20_desktop.srf",
    "&scope=service%3A%3Auser.auth.xboxlive.com%3A%3AMBI_SSL",
    "&display=touch"
);

pub(crate) const TITLEHUB: &str = url!(titlehub);
pub(crate) const USERSTATS_BATCH: &str = url!(userstats "/batch");
pub(crate) const DISPLAY_CATALOG: &str = url!(catalog);
pub(crate) const COLLECTIONS_QUERY: &str = url!(collections "/collections/query");

pub(crate) const MC_API: &str = url!(mc_api);
pub(crate) const MC_GAME: &str = url!(mc "/game/");
pub(crate) const MC_IMAGE: &str = url!(mc "/a/img/catalog");

pub(crate) const HLTB: &str = url!(hltb);
pub(crate) const HLTB_REFERER: &str = url!(hltb "/");
pub(crate) const HLTB_SEARCH: &str = url!(hltb "/api/search/site");
