const express = require("express");
const db = require("../db");
const router = express.Router();

const MIN_BEACH_WIDTH = 25;
const MIN_WAVE_SCORE = 70;

router.get("/", (req, res) => {
  const { project_id } = req.query;
  let sql = `
    SELECT m.*, p.name AS project_name, s.name AS shoreline_name
    FROM monitorings m
    LEFT JOIN projects p ON m.project_id = p.id
    LEFT JOIN shorelines s ON p.shoreline_id = s.id
    WHERE 1=1
  `;
  const params = [];
  if (project_id) {
    sql += " AND m.project_id = ?";
    params.push(project_id);
  }
  sql += " ORDER BY m.monitor_date DESC, m.id DESC";
  const rows = db.prepare(sql).all(...params);
  res.json({ code: 0, data: rows });
});

router.get("/:id", (req, res) => {
  const row = db
    .prepare(
      `
    SELECT m.*, p.name AS project_name, s.name AS shoreline_name
    FROM monitorings m
    LEFT JOIN projects p ON m.project_id = p.id
    LEFT JOIN shorelines s ON p.shoreline_id = s.id
    WHERE m.id = ?
  `,
    )
    .get(req.params.id);
  if (!row) return res.status(404).json({ code: 1, msg: "监测记录不存在" });
  res.json({ code: 0, data: row });
});

function parseQuarter(quarterStr) {
  const match = /^(\d{4})Q([1-4])$/.exec(quarterStr);
  if (!match) return null;
  return { year: parseInt(match[1], 10), quarter: parseInt(match[2], 10) };
}

function isNextQuarter(prev, curr) {
  if (!prev || !curr) return false;
  if (curr.year === prev.year) {
    return curr.quarter === prev.quarter + 1;
  }
  if (curr.year === prev.year + 1) {
    return curr.quarter === 1 && prev.quarter === 4;
  }
  return false;
}

function checkConsecutivePassed(projectId) {
  const all = db
    .prepare(
      `
    SELECT quarter, is_passed, monitor_date FROM monitorings
    WHERE project_id = ? ORDER BY monitor_date ASC, id ASC
  `,
    )
    .all(projectId);

  if (all.length < 2) {
    return { stable: false, count: all.length, consecutive_count: 0 };
  }

  let maxConsecutive = 0;
  let currentConsecutive = 0;
  let lastPassedQuarter = null;

  for (const record of all) {
    const parsed = parseQuarter(record.quarter);
    if (!parsed) continue;

    if (record.is_passed === 1) {
      if (lastPassedQuarter === null) {
        currentConsecutive = 1;
      } else if (isNextQuarter(lastPassedQuarter, parsed)) {
        currentConsecutive += 1;
      } else {
        currentConsecutive = 1;
      }
      lastPassedQuarter = parsed;
      if (currentConsecutive > maxConsecutive) {
        maxConsecutive = currentConsecutive;
      }
    } else {
      currentConsecutive = 0;
      lastPassedQuarter = null;
    }
  }

  const recentPassed = [];
  for (let i = all.length - 1; i >= 0; i--) {
    if (all[i].is_passed === 1) {
      recentPassed.unshift(all[i]);
      if (recentPassed.length >= 2) break;
    } else {
      break;
    }
  }

  let tailStable = false;
  if (recentPassed.length >= 2) {
    const q1 = parseQuarter(recentPassed[0].quarter);
    const q2 = parseQuarter(recentPassed[1].quarter);
    if (q1 && q2 && isNextQuarter(q1, q2)) {
      tailStable = true;
    }
  }

  return {
    stable: tailStable,
    count: all.length,
    consecutive_count: maxConsecutive,
    latest_quarters: recentPassed.map((r) => r.quarter),
  };
}

router.get("/project/:projectId/status", (req, res) => {
  const projectId = req.params.projectId;
  const project = db
    .prepare("SELECT * FROM projects WHERE id = ?")
    .get(projectId);
  if (!project) return res.status(404).json({ code: 1, msg: "工程不存在" });
  const all = db
    .prepare(
      "SELECT * FROM monitorings WHERE project_id = ? ORDER BY monitor_date",
    )
    .all(projectId);
  const stableInfo = checkConsecutivePassed(projectId);
  const passedCount = all.filter((m) => m.is_passed === 1).length;
  res.json({
    code: 0,
    data: {
      project_id: projectId,
      project_name: project.name,
      total_monitoring_count: all.length,
      passed_count: passedCount,
      failed_count: all.length - passedCount,
      is_stable: stableInfo.stable,
      latest_two: all.slice(-2).reverse(),
      remark: stableInfo.stable
        ? "连续两期监测达标，修复成效稳定"
        : all.length < 2
          ? "监测期数不足两期，暂无法判定稳定"
          : "未达到连续两期达标，继续监测",
    },
  });
});

router.post("/", (req, res) => {
  const {
    project_id,
    monitor_date,
    quarter,
    beach_width,
    wave_resistance_score,
    is_passed,
    remark,
  } = req.body;
  if (
    !project_id ||
    !monitor_date ||
    !quarter ||
    beach_width === undefined ||
    wave_resistance_score === undefined
  ) {
    return res.status(400).json({ code: 1, msg: "缺失必填字段" });
  }
  const width = parseFloat(beach_width);
  const score = parseInt(wave_resistance_score, 10);
  if (isNaN(width) || width <= 0)
    return res.status(400).json({ code: 1, msg: "滩面宽度必须为正数" });
  if (isNaN(score) || score < 0 || score > 100)
    return res
      .status(400)
      .json({ code: 1, msg: "抵御风浪能力评分范围为 0-100" });

  const project = db
    .prepare("SELECT * FROM projects WHERE id = ?")
    .get(project_id);
  if (!project) return res.status(404).json({ code: 1, msg: "工程不存在" });
  if (project.status !== "已完工") {
    return res.status(400).json({
      code: 1,
      msg: `工程状态为「${project.status}」，仅已完工工程可录入监测数据`,
    });
  }

  let passed = is_passed;
  if (passed === undefined || passed === null) {
    passed = width >= MIN_BEACH_WIDTH && score >= MIN_WAVE_SCORE ? 1 : 0;
  } else {
    passed = passed ? 1 : 0;
  }

  const info = db
    .prepare(
      `
    INSERT INTO monitorings (project_id, monitor_date, quarter, beach_width, wave_resistance_score, is_passed, remark)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `,
    )
    .run(
      project_id,
      monitor_date,
      quarter,
      width,
      score,
      passed,
      remark || null,
    );

  const stableInfo = checkConsecutivePassed(project_id);

  res.json({
    code: 0,
    data: {
      id: info.lastInsertRowid,
      is_passed: passed,
      auto_calculated: is_passed === undefined || is_passed === null,
      pass_standard: `滩面宽度≥${MIN_BEACH_WIDTH}m 且 抵御风浪评分≥${MIN_WAVE_SCORE}分`,
      is_stable: stableInfo.stable,
      remark: stableInfo.stable
        ? "已连续两期达标，修复成效稳定 ✓"
        : "尚未达到连续两期达标，继续监测",
    },
  });
});

router.put("/:id", (req, res) => {
  const exist = db
    .prepare("SELECT * FROM monitorings WHERE id = ?")
    .get(req.params.id);
  if (!exist) return res.status(404).json({ code: 1, msg: "监测记录不存在" });
  const {
    monitor_date,
    quarter,
    beach_width,
    wave_resistance_score,
    is_passed,
    remark,
  } = req.body;

  let width =
    beach_width !== undefined ? parseFloat(beach_width) : exist.beach_width;
  let score =
    wave_resistance_score !== undefined
      ? parseInt(wave_resistance_score, 10)
      : exist.wave_resistance_score;
  if (isNaN(width) || width <= 0)
    return res.status(400).json({ code: 1, msg: "滩面宽度必须为正数" });
  if (isNaN(score) || score < 0 || score > 100)
    return res
      .status(400)
      .json({ code: 1, msg: "抵御风浪能力评分范围为 0-100" });

  let passed = is_passed !== undefined ? (is_passed ? 1 : 0) : exist.is_passed;

  db.prepare(
    `
    UPDATE monitorings SET
      monitor_date = COALESCE(?, monitor_date),
      quarter = COALESCE(?, quarter),
      beach_width = ?,
      wave_resistance_score = ?,
      is_passed = ?,
      remark = COALESCE(?, remark)
    WHERE id = ?
  `,
  ).run(monitor_date, quarter, width, score, passed, remark, req.params.id);

  const stableInfo = checkConsecutivePassed(exist.project_id);
  res.json({
    code: 0,
    msg: "更新成功",
    data: { is_stable: stableInfo.stable },
  });
});

router.delete("/:id", (req, res) => {
  const exist = db
    .prepare("SELECT * FROM monitorings WHERE id = ?")
    .get(req.params.id);
  if (!exist) return res.status(404).json({ code: 1, msg: "监测记录不存在" });
  db.prepare("DELETE FROM monitorings WHERE id = ?").run(req.params.id);
  res.json({ code: 0, msg: "删除成功" });
});

module.exports = router;
module.exports.MIN_BEACH_WIDTH = MIN_BEACH_WIDTH;
module.exports.MIN_WAVE_SCORE = MIN_WAVE_SCORE;
module.exports.parseQuarter = parseQuarter;
module.exports.isNextQuarter = isNextQuarter;
module.exports.checkConsecutivePassed = checkConsecutivePassed;
