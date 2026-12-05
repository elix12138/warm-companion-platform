// Electron 轻量壳：spawn 本地 API + 零账号自动登录 + 加载 Web 前端
const { app, BrowserWindow } = require("electron");
const { spawn } = require("child_process");
const path = require("path");

let apiProcess = null;
let mainWindow = null;

function startApi() {
  // 启动 NestJS API（零账号模式：local 部署 + ALLOW_ZERO_ACCOUNT=true）
  const env = { ...process.env, DEPLOYMENT_ENV: "local", ALLOW_ZERO_ACCOUNT: "true" };
  apiProcess = spawn("npm.cmd", ["run", "start:api"], {
    cwd: path.join(__dirname, ".."),
    shell: true,
    stdio: "inherit",
    env
  });
  apiProcess.on("exit", (code) => {
    console.log(`API 进程退出，代码 ${code}`);
  });
}

/** 等 API 就绪后自动零账号登录 */
async function waitForApiAndLogin() {
  const maxRetries = 30;
  for (let i = 0; i < maxRetries; i++) {
    try {
      const response = await fetch("http://localhost:3000/api/auth/zero-account", { method: "POST" });
      if (response.ok) {
        console.log("零账号登录成功，打开窗口");
        return;
      }
    } catch {
      // API 还没启动
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  console.log("API 启动超时，仍打开窗口");
}

async function createWindow() {
  // 先等 API 就绪 + 零账号登录
  await waitForApiAndLogin();

  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true
    }
  });
  // 加载 Web 前端（Vite dev server 或 build 产物）
  mainWindow.loadURL("http://localhost:5173");
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  startApi();
  createWindow();
});

app.on("window-all-closed", () => {
  if (apiProcess) apiProcess.kill();
  if (process.platform !== "darwin") app.quit();
});

app.on("activate", () => {
  if (mainWindow === null) createWindow();
});
