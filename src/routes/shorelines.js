const express = require("express");
const db = require("../db");
const router = express.Router();

const VALID_DAMAGE_TYPES = ["滩面萎缩", "岸线退化", "危岩裸露"];
const VALID_LEVELS = ["轻度", "中度", "重度", "极严重"];

router.get("/", (req, res) => {
  const { damage_type, assessment_level } = req.query;
  let sql = `
    SELECT s.*,
      (SELECT COUNT(*) FROM post_disaster_assessments WHERE shoreline_id = s.id) AS post_disaster_assessment_count
    FROM shorelines s WHERE 1=1
  `;
  const params = [];
  if (damage_type) {
    sql += " AND s.damage_type = ?";
    params.push(damage_type);
  }
  if (assessment_level) {
    sql += " AND s.assessment_level = ?";
    params.push(assessment_level);
  }
  sql += " ORDER BY s.id DESC";
  const rows = db.prepare(sql).all(...params);
  res.json({ code: 0, data: rows });
});

router.get("/:id", (req, res) => {
  const row = db
    .prepare("SELECT * FROM shorelines WHERE id = ?")
    .get(req.params.id);
  if (!row) return res.status(404).json({ code: 1, msg: "岸线档案不存在" });
  const assessmentCount = db
    .prepare(
      "SELECT COUNT(*) AS cnt FROM post_disaster_assessments WHERE shoreline_id = ?",
    )
    .get(req.params.id).cnt;
  const relatedAssessments = db
    .prepare(
      `
    SELECT pda.*, se.event_type, se.event_name, se.event_date
    FROM post_disaster_assessments pda
    LEFT JOIN storm_events se ON pda.storm_event_id = se.id
    WHERE pda.shoreline_id = ?
    ORDER BY pda.id DESC
  `,
    )
    .all(req.params.id);
  res.json({
    code: 0,
    data: {
      ...row,
      post_disaster_assessment_count: assessmentCount,
      post_disaster_assessments: relatedAssessments,
    },
  });
});

router.get("/:id/projects", (req, res) => {
  const row = db
    .prepare("SELECT * FROM shorelines WHERE id = ?")
    .get(req.params.id);
  if (!row) return res.status(404).json({ code: 1, msg: "岸线档案不存在" });
  const projects = db
    .prepare(
      `
    SELECT p.*,
      (SELECT stage_name FROM project_stages WHERE project_id = p.id AND status = '进行中' ORDER BY stage_order LIMIT 1) AS current_stage_name,
      (SELECT stage_order FROM project_stages WHERE project_id = p.id AND status = '进行中' ORDER BY stage_order LIMIT 1) AS current_stage_order
    FROM projects p WHERE p.shoreline_id = ? ORDER BY p.id DESC
  `,
    )
    .all(req.params.id);
  const postDisasterProjects = projects.filter(
    (p) => p.source === "post_disaster",
  );
  const appendVolume = projects.reduce((sum, p) => {
    return (
      sum +
      ((parseFloat(p.design_sand_volume) || 0) -
        (parseFloat(p.original_design_sand_volume) || 0))
    );
  }, 0);
  res.json({
    code: 0,
    data: {
      shoreline: row,
      projects,
      post_disaster_project_count: postDisasterProjects.length,
      post_disaster_append_volume: appendVolume,
    },
  });
});

router.post("/", (req, res) => {
  const { name, damage_type, damage_length, assessment_level } = req.body;
  if (!name || !damage_type || !damage_length || !assessment_level) {
    return res.status(400).json({ code: 1, msg: "缺失必填字段" });
  }
  if (!VALID_DAMAGE_TYPES.includes(damage_type)) {
    return res.status(400).json({
      code: 1,
      msg: "受损类型不合法，须为：滩面萎缩/岸线退化/危岩裸露",
    });
  }
  if (!VALID_LEVELS.includes(assessment_level)) {
    return res
      .status(400)
      .json({ code: 1, msg: "评估等级不合法，须为：轻度/中度/重度/极严重" });
  }
  const info = db
    .prepare(
      `
    INSERT INTO shorelines (name, damage_type, damage_length, assessment_level, original_damage_type, original_assessment_level)
    VALUES (?, ?, ?, ?, ?, ?)
  `,
    )
    .run(
      name,
      damage_type,
      damage_length,
      assessment_level,
      damage_type,
      assessment_level,
    );
  res.json({ code: 0, data: { id: info.lastInsertRowid } });
});

router.put("/:id", (req, res) => {
  const exist = db
    .prepare("SELECT * FROM shorelines WHERE id = ?")
    .get(req.params.id);
  if (!exist) return res.status(404).json({ code: 1, msg: "岸线档案不存在" });
  const { name, damage_type, damage_length, assessment_level } = req.body;
  if (damage_type && !VALID_DAMAGE_TYPES.includes(damage_type)) {
    return res.status(400).json({ code: 1, msg: "受损类型不合法" });
  }
  if (assessment_level && !VALID_LEVELS.includes(assessment_level)) {
    return res.status(400).json({ code: 1, msg: "评估等级不合法" });
  }
  db.prepare(
    `
    UPDATE shorelines SET
      name = COALESCE(?, name),
      damage_type = COALESCE(?, damage_type),
      damage_length = COALESCE(?, damage_length),
      assessment_level = COALESCE(?, assessment_level)
    WHERE id = ?
  `,
  ).run(name, damage_type, damage_length, assessment_level, req.params.id);
  res.json({ code: 0, msg: "更新成功" });
});

router.delete("/:id", (req, res) => {
  const exist = db
    .prepare("SELECT * FROM shorelines WHERE id = ?")
    .get(req.params.id);
  if (!exist) return res.status(404).json({ code: 1, msg: "岸线档案不存在" });
  const projectCount = db
    .prepare("SELECT COUNT(*) as cnt FROM projects WHERE shoreline_id = ?")
    .get(req.params.id).cnt;
  if (projectCount > 0) {
    return res.status(400).json({
      code: 1,
      msg: `该岸线下有 ${projectCount} 个修复工程，无法删除`,
    });
  }
  db.prepare("DELETE FROM shorelines WHERE id = ?").run(req.params.id);
  res.json({ code: 0, msg: "删除成功" });
});

module.exports = router;
