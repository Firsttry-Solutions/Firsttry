declare const user: string; declare const base: string; declare const axios: any; declare const requestJira: any;
// ruleid: ft-fetch-with-user-input, forge-unsanctioned-fetch
fetch(user);
// ruleid: ft-fetch-with-user-input, forge-unsanctioned-fetch, forge-ssrf-url-construction
fetch(base + user);
// ruleid: ft-fetch-with-user-input, forge-unsanctioned-fetch, forge-ssrf-url-construction
fetch(`${base}${user}`);
// ruleid: forge-unsanctioned-fetch
fetch("https://example.invalid/static");
// ruleid: forge-ssrf-url-construction, ft-fetch-with-user-input, forge-unsanctioned-fetch
fetch(new URL(user));
// ok: forge-ssrf-url-construction, ft-fetch-with-user-input, forge-ssrf-url-construction
const parsedOnly = new URL(user);
// ok: forge-ssrf-url-construction, ft-fetch-with-user-input, forge-unsanctioned-fetch, forge-ssrf-url-construction
requestJira(user);
// ruleid: ft-axios-with-user-input
axios.get(base + user);
// ruleid: ft-axios-with-user-input
axios.post(base + user, {});
// ruleid: ft-axios-with-user-input
axios({ url: user });
// ok: ft-axios-with-user-input
axios.get("https://example.invalid/static");
