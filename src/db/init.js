const db = require("./index");

const STAGES = [
  { order: 1, name: "方案设计" },
  { order: 2, name: "补砂施工" },
  { order: 3, name: "植被栽种" },
  { order: 4, name: "验收监测" },
];

const LEVEL_WEIGHT = {
  轻度: 1,
  中度: 2,
  重度: 3,
  极严重: 4,
};

function createTables() {
  const stmts = [
    `CREATE TABLE IF NOT EXISTS shorelines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      damage_type TEXT NOT NULL CHECK(damage_type IN ('滩面萎缩','岸线退化','危岩裸露')),
      damage_length REAL NOT NULL,
      assessment_level TEXT NOT NULL CHECK(assessment_level IN ('轻度','中度','重度','极严重')),
      original_damage_type TEXT,
      original_assessment_level TEXT,
      created_at TEXT DEFAULT (datetime('now','localtime'))
    )`,
    `CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      shoreline_id INTEGER NOT NULL,
      project_type TEXT NOT NULL CHECK(project_type IN ('补砂','植被固沙','危岩防护')),
      name TEXT NOT NULL,
      design_sand_volume REAL DEFAULT 0,
      original_design_sand_volume REAL DEFAULT 0,
      status TEXT NOT NULL DEFAULT '进行中' CHECK(status IN ('进行中','已完工','已暂停')),
      source TEXT NOT NULL DEFAULT 'normal' CHECK(source IN ('normal','post_disaster')),
      post_disaster_assessment_id INTEGER,
      parent_project_id INTEGER,
      created_at TEXT DEFAULT (datetime('now','localtime')),
      FOREIGN KEY (shoreline_id) REFERENCES shorelines(id)
    )`,
    `CREATE TABLE IF NOT EXISTS storm_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_type TEXT NOT NULL CHECK(event_type IN ('台风','风暴潮')),
      event_name TEXT NOT NULL,
      event_date TEXT NOT NULL,
      remark TEXT,
      created_at TEXT DEFAULT (datetime('now','localtime'))
    )`,
    `CREATE TABLE IF NOT EXISTS storm_event_shorelines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      storm_event_id INTEGER NOT NULL,
      shoreline_id INTEGER NOT NULL,
      affected_length REAL,
      created_at TEXT DEFAULT (datetime('now','localtime')),
      FOREIGN KEY (storm_event_id) REFERENCES storm_events(id),
      FOREIGN KEY (shoreline_id) REFERENCES shorelines(id)
    )`,
    `CREATE TABLE IF NOT EXISTS post_disaster_assessments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      storm_event_id INTEGER NOT NULL,
      shoreline_id INTEGER NOT NULL,
      original_damage_type TEXT NOT NULL,
      original_assessment_level TEXT NOT NULL,
      new_damage_type TEXT NOT NULL,
      new_assessment_level TEXT NOT NULL,
      is_worse INTEGER NOT NULL DEFAULT 0 CHECK(is_worse IN (0,1)),
      remark TEXT,
      created_at TEXT DEFAULT (datetime('now','localtime')),
      FOREIGN KEY (storm_event_id) REFERENCES storm_events(id),
      FOREIGN KEY (shoreline_id) REFERENCES shorelines(id)
    )`,
    `CREATE TABLE IF NOT EXISTS project_stages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      stage_name TEXT NOT NULL,
      stage_order INTEGER NOT NULL CHECK(stage_order IN (1,2,3,4)),
      status TEXT NOT NULL DEFAULT '未开始' CHECK(status IN ('未开始','进行中','已验收通过','验收不通过')),
      started_at TEXT,
      inspected_at TEXT,
      inspection_result TEXT,
      inspection_remark TEXT,
      FOREIGN KEY (project_id) REFERENCES projects(id)
    )`,
    `CREATE TABLE IF NOT EXISTS sand_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      volume REAL NOT NULL,
      sand_source TEXT NOT NULL,
      construction_segment TEXT NOT NULL,
      batch_date TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now','localtime')),
      FOREIGN KEY (project_id) REFERENCES projects(id)
    )`,
    `CREATE TABLE IF NOT EXISTS monitorings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      monitor_date TEXT NOT NULL,
      quarter TEXT NOT NULL,
      beach_width REAL NOT NULL,
      wave_resistance_score INTEGER NOT NULL CHECK(wave_resistance_score BETWEEN 0 AND 100),
      is_passed INTEGER NOT NULL DEFAULT 0 CHECK(is_passed IN (0,1)),
      remark TEXT,
      created_at TEXT DEFAULT (datetime('now','localtime')),
      FOREIGN KEY (project_id) REFERENCES projects(id)
    )`,
  ];
  const tx = db.transaction(() => {
    for (const sql of stmts) {
      try {
        db.exec(sql);
      } catch (e) {
        console.log("[DB] 创建表跳过:", e.message);
      }
    }
  });
  tx();
  console.log("[DB] 表结构创建完成");
}

function migrateExistingData() {
  const cols = db.prepare("PRAGMA table_info(shorelines)").all();
  const colNames = cols.map((c) => c.name);
  if (!colNames.includes("original_damage_type")) {
    try {
      db.exec(`
        ALTER TABLE shorelines ADD COLUMN original_damage_type TEXT;
        ALTER TABLE shorelines ADD COLUMN original_assessment_level TEXT;
      `);
      db.prepare(
        `
        UPDATE shorelines SET 
          original_damage_type = damage_type,
          original_assessment_level = assessment_level
        WHERE original_damage_type IS NULL
      `,
      ).run();
      console.log("[DB] 迁移 shorelines 原始字段完成");
    } catch (e) {
      console.log("[DB] shorelines 迁移跳过:", e.message);
    }
  }

  const pCols = db.prepare("PRAGMA table_info(projects)").all();
  const pColNames = pCols.map((c) => c.name);
  if (!pColNames.includes("original_design_sand_volume")) {
    try {
      db.exec(`
        ALTER TABLE projects ADD COLUMN original_design_sand_volume REAL DEFAULT 0;
        ALTER TABLE projects ADD COLUMN source TEXT NOT NULL DEFAULT 'normal' CHECK(source IN ('normal','post_disaster'));
        ALTER TABLE projects ADD COLUMN post_disaster_assessment_id INTEGER;
        ALTER TABLE projects ADD COLUMN parent_project_id INTEGER;
      `);
      db.prepare(
        `
        UPDATE projects SET original_design_sand_volume = design_sand_volume
        WHERE original_design_sand_volume = 0 OR original_design_sand_volume IS NULL
      `,
      ).run();
      console.log("[DB] 迁移 projects 灾后字段完成");
    } catch (e) {
      console.log("[DB] projects 迁移跳过:", e.message);
    }
  }
}

function seedData() {
  const shorelineCount = db
    .prepare("SELECT COUNT(*) as cnt FROM shorelines")
    .get().cnt;
  if (shorelineCount > 0) {
    console.log("[DB] 已有数据，跳过种子数据导入");
    migrateExistingData();
    return;
  }

  const insertShoreline = db.prepare(`
    INSERT INTO shorelines (name, damage_type, damage_length, assessment_level, original_damage_type, original_assessment_level)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const insertProject = db.prepare(`
    INSERT INTO projects (shoreline_id, project_type, name, design_sand_volume, original_design_sand_volume, status, source)
    VALUES (?, ?, ?, ?, ?, ?, 'normal')
  `);

  const insertStage = db.prepare(`
    INSERT INTO project_stages (project_id, stage_name, stage_order, status, started_at, inspected_at, inspection_result, inspection_remark)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertSandBatch = db.prepare(`
    INSERT INTO sand_batches (project_id, volume, sand_source, construction_segment, batch_date)
    VALUES (?, ?, ?, ?, ?)
  `);

  const insertMonitoring = db.prepare(`
    INSERT INTO monitorings (project_id, monitor_date, quarter, beach_width, wave_resistance_score, is_passed, remark)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  // ========== 岸线1: 丁沟头沙滩 - 滩面萎缩（已完工，稳定达标） ==========
  const s1 = insertShoreline.run(
    "丁沟头沙滩",
    "滩面萎缩",
    1200,
    "重度",
    "滩面萎缩",
    "重度",
  ).lastInsertRowid;
  const p1 = insertProject.run(
    s1,
    "补砂",
    "丁沟头沙滩补砂固沙工程",
    50000,
    50000,
    "已完工",
  ).lastInsertRowid;
  // 4个阶段都已验收通过
  insertStage.run(
    p1,
    "方案设计",
    1,
    "已验收通过",
    "2023-01-10 09:00:00",
    "2023-02-15 14:30:00",
    "通过",
    "方案符合岸线实际",
  );
  insertStage.run(
    p1,
    "补砂施工",
    2,
    "已验收通过",
    "2023-03-01 08:00:00",
    "2023-06-20 16:00:00",
    "通过",
    "补砂方量达标",
  );
  insertStage.run(
    p1,
    "植被栽种",
    3,
    "已验收通过",
    "2023-07-05 08:00:00",
    "2023-09-10 15:00:00",
    "通过",
    "植被存活率92%",
  );
  insertStage.run(
    p1,
    "验收监测",
    4,
    "已验收通过",
    "2023-10-01 09:00:00",
    "2023-12-25 10:00:00",
    "通过",
    "整体验收合格",
  );
  // 补砂批次
  insertSandBatch.run(p1, 20000, "舟山外海采砂区", "丁沟头东段", "2023-03-15");
  insertSandBatch.run(p1, 18000, "舟山外海采砂区", "丁沟头中段", "2023-04-20");
  insertSandBatch.run(p1, 12000, "舟山外海采砂区", "丁沟头西段", "2023-05-28");
  // 季度监测（连续4期达标）
  insertMonitoring.run(p1, "2024-01-15", "2024Q1", 35.5, 85, 1, "滩面宽度稳定");
  insertMonitoring.run(p1, "2024-04-20", "2024Q2", 36.2, 88, 1, "抵御风浪良好");
  insertMonitoring.run(
    p1,
    "2024-07-18",
    "2024Q3",
    35.8,
    86,
    1,
    "夏季台风后稳定",
  );
  insertMonitoring.run(p1, "2024-10-22", "2024Q4", 36.5, 90, 1, "修复成效稳定");

  // ========== 岸线2: 鹰嘴岩岸段 - 危岩裸露（施工中，卡在植被栽种阶段） ==========
  const s2 = insertShoreline.run(
    "鹰嘴岩岸段",
    "危岩裸露",
    450,
    "极严重",
    "危岩裸露",
    "极严重",
  ).lastInsertRowid;
  const p2 = insertProject.run(
    s2,
    "危岩防护",
    "鹰嘴岩危岩防护与植被修复工程",
    8000,
    8000,
    "进行中",
  ).lastInsertRowid;
  insertStage.run(
    p2,
    "方案设计",
    1,
    "已验收通过",
    "2024-02-01 09:00:00",
    "2024-03-10 14:00:00",
    "通过",
    "危岩防护方案可行",
  );
  insertStage.run(
    p2,
    "补砂施工",
    2,
    "已验收通过",
    "2024-04-01 08:00:00",
    "2024-05-15 16:00:00",
    "通过",
    "基础补砂完成",
  );
  insertStage.run(
    p2,
    "植被栽种",
    3,
    "进行中",
    "2024-06-01 08:00:00",
    null,
    null,
    null,
  );
  insertStage.run(p2, "验收监测", 4, "未开始", null, null, null, null);
  insertSandBatch.run(p2, 5000, "本地砂石料场", "鹰嘴岩坡脚", "2024-04-10");
  insertSandBatch.run(p2, 2500, "本地砂石料场", "鹰嘴岩坡脚", "2024-05-02");

  // ========== 岸线3: 南塘湾岸线 - 岸线退化（施工中，卡在方案设计验收不通过） ==========
  const s3 = insertShoreline.run(
    "南塘湾岸线",
    "岸线退化",
    800,
    "中度",
    "岸线退化",
    "中度",
  ).lastInsertRowid;
  const p3 = insertProject.run(
    s3,
    "植被固沙",
    "南塘湾岸线植被固沙工程",
    15000,
    15000,
    "进行中",
  ).lastInsertRowid;
  insertStage.run(
    p3,
    "方案设计",
    1,
    "验收不通过",
    "2024-08-01 09:00:00",
    "2024-09-10 14:00:00",
    "不通过",
    "植被选型不符合本地气候，需重新设计",
  );
  insertStage.run(p3, "补砂施工", 2, "未开始", null, null, null, null);
  insertStage.run(p3, "植被栽种", 3, "未开始", null, null, null, null);
  insertStage.run(p3, "验收监测", 4, "未开始", null, null, null, null);

  // ========== 岸线4: 北沙嘴 - 滩面萎缩（施工中，卡在补砂施工） ==========
  const s4 = insertShoreline.run(
    "北沙嘴岸段",
    "滩面萎缩",
    650,
    "重度",
    "滩面萎缩",
    "重度",
  ).lastInsertRowid;
  const p4 = insertProject.run(
    s4,
    "补砂",
    "北沙嘴滩面补砂修复工程",
    30000,
    30000,
    "进行中",
  ).lastInsertRowid;
  insertStage.run(
    p4,
    "方案设计",
    1,
    "已验收通过",
    "2024-09-15 09:00:00",
    "2024-10-20 14:00:00",
    "通过",
    "补砂方案合理",
  );
  insertStage.run(
    p4,
    "补砂施工",
    2,
    "进行中",
    "2024-11-01 08:00:00",
    null,
    null,
    null,
  );
  insertStage.run(p4, "植被栽种", 3, "未开始", null, null, null, null);
  insertStage.run(p4, "验收监测", 4, "未开始", null, null, null, null);
  insertSandBatch.run(p4, 10000, "东海采砂区", "北沙嘴东段", "2024-11-10");
  insertSandBatch.run(p4, 8000, "东海采砂区", "北沙嘴中段", "2024-12-05");

  // ========== 岸线5: 西岬角 - 危岩裸露（刚建档，未开工） ==========
  insertShoreline.run(
    "西岬角岸段",
    "危岩裸露",
    280,
    "中度",
    "危岩裸露",
    "中度",
  );

  // ========== 岸线6: 东沙湾 - 滩面萎缩（已完工，但仅一期监测达标） ==========
  const s6 = insertShoreline.run(
    "东沙湾沙滩",
    "滩面萎缩",
    520,
    "中度",
    "滩面萎缩",
    "中度",
  ).lastInsertRowid;
  const p6 = insertProject.run(
    s6,
    "补砂",
    "东沙湾沙滩补砂工程",
    20000,
    20000,
    "已完工",
  ).lastInsertRowid;
  insertStage.run(
    p6,
    "方案设计",
    1,
    "已验收通过",
    "2023-06-01 09:00:00",
    "2023-07-10 14:00:00",
    "通过",
    "设计合理",
  );
  insertStage.run(
    p6,
    "补砂施工",
    2,
    "已验收通过",
    "2023-08-01 08:00:00",
    "2023-10-15 16:00:00",
    "通过",
    "补砂完成",
  );
  insertStage.run(
    p6,
    "植被栽种",
    3,
    "已验收通过",
    "2023-11-01 08:00:00",
    "2023-12-20 15:00:00",
    "通过",
    "植被栽种完成",
  );
  insertStage.run(
    p6,
    "验收监测",
    4,
    "已验收通过",
    "2024-01-10 09:00:00",
    "2024-03-05 10:00:00",
    "通过",
    "验收合格",
  );
  insertSandBatch.run(p6, 12000, "附近海砂淡化场", "东沙湾全段", "2023-08-20");
  insertSandBatch.run(p6, 8000, "附近海砂淡化场", "东沙湾全段", "2023-09-25");
  insertMonitoring.run(
    p6,
    "2024-10-10",
    "2024Q4",
    28.5,
    72,
    1,
    "首期监测达标，需继续观察",
  );

  console.log("[DB] 种子数据导入完成");
  console.log(
    "  - 岸线档案: 6 条（丁沟头、鹰嘴岩、南塘湾、北沙嘴、西岬角、东沙湾）",
  );
  console.log(
    "  - 修复工程: 5 个（覆盖各阶段：已完工稳定、已完工待观察、施工中、验收不通过、未开工）",
  );
}

function init() {
  createTables();
  seedData();
  console.log("[DB] 数据库初始化全部完成 ✓");
}

if (require.main === module) {
  init();
  db.close();
}

module.exports = { init, STAGES, LEVEL_WEIGHT };
