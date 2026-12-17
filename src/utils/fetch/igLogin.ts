import fs from "node:fs";

const usersPath = __dirname + "/../../../config/users.json";
const users: { username: string; password: string; deviceId?: string }[] = fs.existsSync(usersPath)
  ? JSON.parse(fs.readFileSync(usersPath, "utf-8"))
  : [];
import { ThreadsAPI } from "threads-api";
// Resolve from threads-api's location so this is the exact axios instance it sends requests with
const axios = require(require.resolve("axios", { paths: [require.resolve("threads-api")] }));

// threads-api throws a bare "Login Failed" and discards Instagram's response; keep it to log why
let lastLoginResponse = "";
axios.interceptors.response.use((res: any) => {
  if (res.config?.url?.includes("send_login_request")) lastLoginResponse = String(res.data);
  return res;
});

function describeLoginResponse() {
  if (!lastLoginResponse) return "";
  const text = lastLoginResponse.replaceAll("\\", "");
  const hints = new Set(
    text.match(
      /"(error_type|error_title|error_message|message|exception_name|checkpoint_url|challenge_url)":"[^"]{1,200}"/g
    )
  );
  return hints.size > 0 ? [...hints].join(" ") : text.slice(0, 500);
}

let tokenStore = {
  token: "",
  timestamp: 0,
  username: "",
};
// Concurrent callers share one in-flight login; after every account fails, wait before retrying
const LOGIN_RETRY_AFTER = 10 * 60 * 1000;
let pendingLogin: Promise<typeof tokenStore | false> | null = null;
let lastLoginFailure = 0;
let hasReadTokenFile = false;

const generatedDir = __dirname + "/../../../generated";
const tokenFilePath = generatedDir + "/token.json";

function readTokenFile() {
  if (!fs.existsSync(tokenFilePath)) return;
  let tokenFile = fs.readFileSync(tokenFilePath, "utf-8");
  let tokenFileJson = JSON.parse(tokenFile);
  tokenStore = tokenFileJson;
}

function writeTokenFile() {
  fs.mkdirSync(generatedDir, { recursive: true });
  fs.writeFileSync(tokenFilePath, JSON.stringify(tokenStore));
}

/*async function runIgLogin() {
  if (runningLogin) return false;
  if (!users.length) return false;
  let filteredArray = users.filter(
    (user) => !failedCredentials.includes(user.username)
  );
  let trialUser = filteredArray[0];

  try {
    runningLogin = true;
    const ig = new IgApiClient();
    ig.state.generateDevice(trialUser.username);
    await ig.simulate.preLoginFlow();
    await ig.account.login(trialUser.username, trialUser.password);
    if (ig.state && (ig.state as any).authorization) {
      tokenStore = {
        token: (ig.state as any).authorization,
        timestamp: Date.now(),
        username: trialUser.username,
      };
      runningLogin = false;
      writeTokenFile();
      return tokenStore;
    } else {
      failedCredentials.push(trialUser.username);
      return false;
    }
  } catch (e) {
    return false;
  }
}*/
/* threads-api reads the password encryption key from /api/v1/qe/sync/, which Instagram removed
   (404). /api/v1/launcher/sync/ still returns the same ig-set-password-encryption-* headers. */
async function passwordKeyHeaders() {
  const res = await fetch("https://i.instagram.com/api/v1/launcher/sync/", {
    method: "POST",
    headers: {
      "User-Agent": "Barcelona 291.0.0.31.111 Android",
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      "X-Ig-App-Id": "238260118697367",
    },
    body:
      "signed_body=SIGNATURE." +
      encodeURIComponent(
        JSON.stringify({ id: crypto.randomUUID(), server_config_retrieval: "1" })
      ),
  });
  const keyId = res.headers.get("ig-set-password-encryption-key-id");
  const pubKey = res.headers.get("ig-set-password-encryption-pub-key");
  if (!keyId || !pubKey)
    throw new Error(`launcher/sync returned no password key (status ${res.status})`);
  return {
    headers: {
      "ig-set-password-encryption-key-id": keyId,
      "ig-set-password-encryption-pub-key": pubKey,
    },
  };
}

async function runIgLogin(trialUser: (typeof users)[number]) {
  lastLoginResponse = "";
  try {
    const threads = new ThreadsAPI({
      username: trialUser.username,
      password: trialUser.password,
      deviceID: trialUser.deviceId || undefined,
    });
    // Keep the fork's explicit password-key fetch (production-proven, clear error when the
    // key is missing) rather than upstream's inline variant coupled to threads-api internals
    (threads as any).syncLoginExperiments = passwordKeyHeaders;
    await threads.login();
    if (!threads.token) return false;

    tokenStore = {
      token: "Bearer IGT:2:" + threads.token,
      timestamp: Date.now(),
      username: trialUser.username,
    };
    writeTokenFile();
    return tokenStore;
  } catch (e) {
    // Keep the fork's redaction (error text can echo credentials) and upstream's
    // describeLoginResponse() diagnostics (Instagram's actual error, captured by the
    // axios interceptor above); redact the combined text.
    const error = e as any;
    let message =
      (typeof error?.message == "string" ? error.message : "none") +
      " " +
      describeLoginResponse();
    for (const secret of [
      trialUser.username,
      trialUser.password,
      trialUser.deviceId,
    ]) {
      if (secret) message = message.split(secret).join("[redacted]");
    }
    message = message.replace(/https?:\/\/\S+/g, "[url]").slice(0, 400);
    console.error(
      `[LOGIN] failed error=${error?.name ?? "unknown"} status=${error?.response?.status ?? "none"} code=${error?.code ?? "none"} message=${message}`
    );
    return false;
  }
}

async function loginAnyUser() {
  if (!users.length) {
    console.error("[LOGIN] no configured accounts");
    lastLoginFailure = Date.now();
    return false;
  }
  for (const user of users) {
    const result = await runIgLogin(user);
    if (result) return result;
  }
  lastLoginFailure = Date.now();
  return false;
}

async function login(retrieveOnly: boolean = false) {
  if (!hasReadTokenFile) {
    readTokenFile();
    hasReadTokenFile = true;
  }

  if (retrieveOnly) {
    if (tokenStore.token.length == 0) return false;
    return tokenStore;
  }

  if (tokenStore.token) return tokenStore;
  if (!users.length || Date.now() - lastLoginFailure < LOGIN_RETRY_AFTER) {
    return false;
  }
  pendingLogin ??= loginAnyUser().finally(() => (pendingLogin = null));
  return await pendingLogin;
}

async function refreshToken() {
  tokenStore = {
    token: "",
    timestamp: 0,
    username: "",
  };
  writeTokenFile();

  return await login();
}

export { login, refreshToken };
