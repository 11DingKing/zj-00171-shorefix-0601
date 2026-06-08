const express = require("express");
const cors = require("cors");
const morgan = require("morgan");
const path = require("path");
const fs = require("fs");
const { init } = require("./src/db/init");

const shorelinesRouter = require("./src/routes/shorelines");
const projectsRouter = require("./src/routes/projects");
const sandBatchesRouter = require("./src/routes/sandBatches");
const monitoringsRouter = require("./src/routes/monitorings");
const statsRouter = require("./src/routes/stats");
const postDisasterRouter = require("./src/routes/postDisaster");

const dbPath = path.join(__dirname, "shorefix.db");
if (!fs.existsSync(dbPath)) {
  console.log("[App] 数据库文件不存在，自动初始化...");
  init();
}

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use(morgan("dev"));

app.get("/", (req, res) => {
  res.json({
    code: 0,
    msg: "海岛岸线生态修复项目管理服务端运行正常",
    version: "1.1.0",
    docs: {
      shorelines: "/api/shorelines - 岸线档案管理",
      projects: "/api/projects - 修复工程管理",
      sand_batches: "/api/sand-batches - 补砂批次记录",
      monitorings: "/api/monitorings - 季度监测记录",
      post_disaster: "/api/post-disaster - 灾后复评与过境事件",
      stats: "/api/stats - 统计分析",
      dashboard: "/api/stats/dashboard - 概览面板",
    },
  });
});

app.use("/api/shorelines", shorelinesRouter);
app.use("/api/projects", projectsRouter);
app.use("/api/sand-batches", sandBatchesRouter);
app.use("/api/monitorings", monitoringsRouter);
app.use("/api/post-disaster", postDisasterRouter);
app.use("/api/stats", statsRouter);

app.use((err, req, res, next) => {
  console.error("[Error]", err);
  res.status(500).json({ code: 1, msg: "服务器内部错误", detail: err.message });
});

app.use((req, res) => {
  res.status(404).json({ code: 1, msg: "接口不存在" });
});

app.listen(PORT, () => {
  console.log("");
  console.log("========================================");
  console.log("  海岛岸线生态修复项目管理服务端");
  console.log("  Shoreline Ecological Restoration Server");
  console.log("========================================");
  console.log(`  服务地址: http://localhost:${PORT}`);
  console.log(`  数据库:   shorefix.db (SQLite)`);
  console.log("");
  console.log("  主要接口:");
  console.log("    GET  /api/shorelines                - 岸线档案列表");
  console.log("    POST /api/shorelines                - 新增岸线档案");
  console.log("    GET  /api/projects                  - 修复工程列表");
  console.log("    POST /api/projects                  - 新建修复工程");
  console.log("    POST /api/projects/:id/stages/:order/start   - 开工某阶段");
  console.log("    POST /api/projects/:id/stages/:order/inspect - 验收某阶段");
  console.log("    GET  /api/sand-batches              - 补砂批次列表");
  console.log(
    "    POST /api/sand-batches              - 新增补砂批次(含超限拦截)",
  );
  console.log("    GET  /api/monitorings               - 监测记录列表");
  console.log("    POST /api/monitorings               - 新增季度监测");
  console.log("  ---- 灾后复评 ----");
  console.log(
    "    GET  /api/post-disaster/storm-events          - 过境事件列表",
  );
  console.log(
    "    POST /api/post-disaster/storm-events          - 登记过境事件(含受影响岸段)",
  );
  console.log(
    "    GET  /api/post-disaster/storm-events/:id      - 过境事件详情",
  );
  console.log(
    "    POST /api/post-disaster/storm-events/:id/shorelines - 更新受影响岸段",
  );
  console.log(
    "    GET  /api/post-disaster/assessments           - 灾后复评列表",
  );
  console.log(
    "    POST /api/post-disaster/assessments           - 提交灾后复评",
  );
  console.log(
    "    POST /api/post-disaster/assessments/:id/add-project   - 追加专项修复工程",
  );
  console.log(
    "    POST /api/post-disaster/assessments/:id/append-volume - 给在建工程追加设计方量",
  );
  console.log("  ---- 统计 ----");
  console.log("    GET  /api/stats/overview            - 总体概览");
  console.log("    GET  /api/stats/shoreline-repair-length - 各岸段修复长度");
  console.log("    GET  /api/stats/sand-volume         - 补砂方量统计");
  console.log("    GET  /api/stats/pass-rate           - 成效达标率");
  console.log("    GET  /api/stats/stage-blocking      - 施工卡点统计");
  console.log("    GET  /api/stats/post-disaster       - 灾后复评专项统计");
  console.log("    GET  /api/stats/dashboard           - 仪表盘数据");
  console.log("========================================");
  console.log("");
});
