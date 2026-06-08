const express = require("express");
const db = require("../db");
const { STAGES } = require("../db/init");
const router = express.Router();

const VALID_PROJECT_TYPES = ["补砂", "植被固沙", "危岩防护"];
const VALID_PROJECT_STATUS = ["进行中", "已完工", "已暂停"];
const VALID_STAGE_STATUS = ["未开始", "进行中", "已验收通过", "验收不通过"];

function createStagesForProject(projectId) {
  const insert = db.prepare(`
    INSERT INTO project_stages (project_id, stage_name, stage_order, status)
    VALUES (?, ?, ?, '未开始')
  `);
  const tx = db.transaction((pid) => {
    STAGES.forEach((s) => insert.run(pid, s.name, s.order));
  });
  tx(projectId);
}

router.get("/", (req, res) => {
  const { status, project_type, shoreline_id, source } = req.query;
  let sql = `
    SELECT p.*, s.name AS shoreline_name, s.damage_type, s.damage_length,
      (SELECT stage_name FROM project_stages WHERE project_id = p.id AND status = '进行中' ORDER BY stage_order LIMIT 1) AS current_stage_name,
      (SELECT stage_order FROM project_stages WHERE project_id = p.id AND status = '进行中' ORDER BY stage_order LIMIT 1) AS current_stage_order,
      (SELECT MAX(stage_order) FROM project_stages WHERE project_id = p.id AND status = '已验收通过') AS last_passed_stage,
      (p.design_sand_volume - p.original_design_sand_volume) AS append_sand_volume
    FROM projects p
    LEFT JOIN shorelines s ON p.shoreline_id = s.id
    WHERE 1=1
  `;
  const params = [];
  if (status) {
    sql += " AND p.status = ?";
    params.push(status);
  }
  if (project_type) {
    sql += " AND p.project_type = ?";
    params.push(project_type);
  }
  if (shoreline_id) {
    sql += " AND p.shoreline_id = ?";
    params.push(shoreline_id);
  }
  if (source) {
    sql += " AND p.source = ?";
    params.push(source);
  }
  sql += " ORDER BY p.id DESC";
  const rows = db.prepare(sql).all(...params);
  res.json({ code: 0, data: rows });
});

router.get("/:id", (req, res) => {
  const project = db
    .prepare(
      `
    SELECT p.*, s.name AS shoreline_name, s.damage_type, s.damage_length, s.assessment_level,
      (p.design_sand_volume - p.original_design_sand_volume) AS append_sand_volume
    FROM projects p LEFT JOIN shorelines s ON p.shoreline_id = s.id WHERE p.id = ?
  `,
    )
    .get(req.params.id);
  if (!project) return res.status(404).json({ code: 1, msg: "工程不存在" });
  const stages = db
    .prepare(
      "SELECT * FROM project_stages WHERE project_id = ? ORDER BY stage_order",
    )
    .all(req.params.id);
  const sandBatches = db
    .prepare(
      "SELECT * FROM sand_batches WHERE project_id = ? ORDER BY batch_date DESC",
    )
    .all(req.params.id);
  const monitorings = db
    .prepare(
      "SELECT * FROM monitorings WHERE project_id = ? ORDER BY monitor_date DESC",
    )
    .all(req.params.id);
  const totalSand = sandBatches.reduce((sum, b) => sum + b.volume, 0);
  let relatedAssessment = null;
  if (project.post_disaster_assessment_id) {
    relatedAssessment = db
      .prepare(
        `
      SELECT pda.*, se.event_type, se.event_name, se.event_date
      FROM post_disaster_assessments pda
      LEFT JOIN storm_events se ON pda.storm_event_id = se.id
      WHERE pda.id = ?
    `,
      )
      .get(project.post_disaster_assessment_id);
  }
  res.json({
    code: 0,
    data: {
      ...project,
      stages,
      sand_batches: sandBatches,
      total_sand_volume: totalSand,
      remaining_sand_volume: project.design_sand_volume - totalSand,
      monitorings,
      post_disaster_assessment: relatedAssessment,
    },
  });
});

router.post("/", (req, res) => {
  const { shoreline_id, project_type, name, design_sand_volume } = req.body;
  if (!shoreline_id || !project_type || !name) {
    return res.status(400).json({ code: 1, msg: "缺失必填字段" });
  }
  if (!VALID_PROJECT_TYPES.includes(project_type)) {
    return res
      .status(400)
      .json({ code: 1, msg: "工程类型不合法，须为：补砂/植被固沙/危岩防护" });
  }
  const shoreline = db
    .prepare("SELECT * FROM shorelines WHERE id = ?")
    .get(shoreline_id);
  if (!shoreline)
    return res.status(404).json({ code: 1, msg: "岸线档案不存在" });

  const vol = design_sand_volume || 0;
  const info = db
    .prepare(
      `
    INSERT INTO projects (shoreline_id, project_type, name, design_sand_volume, original_design_sand_volume, source)
    VALUES (?, ?, ?, ?, ?, 'normal')
  `,
    )
    .run(shoreline_id, project_type, name, vol, vol);

  createStagesForProject(info.lastInsertRowid);
  res.json({ code: 0, data: { id: info.lastInsertRowid } });
});

router.put("/:id", (req, res) => {
  const exist = db
    .prepare("SELECT * FROM projects WHERE id = ?")
    .get(req.params.id);
  if (!exist) return res.status(404).json({ code: 1, msg: "工程不存在" });
  const { name, design_sand_volume, status } = req.body;
  if (status && !VALID_PROJECT_STATUS.includes(status)) {
    return res.status(400).json({ code: 1, msg: "工程状态不合法" });
  }
  db.prepare(
    `
    UPDATE projects SET
      name = COALESCE(?, name),
      design_sand_volume = COALESCE(?, design_sand_volume),
      status = COALESCE(?, status)
    WHERE id = ?
  `,
  ).run(name, design_sand_volume, status, req.params.id);
  res.json({ code: 0, msg: "更新成功" });
});

router.post("/:id/stages/:stageOrder/start", (req, res) => {
  const projectId = req.params.id;
  const stageOrder = parseInt(req.params.stageOrder, 10);
  const project = db
    .prepare("SELECT * FROM projects WHERE id = ?")
    .get(projectId);
  if (!project) return res.status(404).json({ code: 1, msg: "工程不存在" });
  if (project.status !== "进行中")
    return res
      .status(400)
      .json({ code: 1, msg: "工程非进行中状态，无法推进阶段" });
  if (![1, 2, 3, 4].includes(stageOrder))
    return res.status(400).json({ code: 1, msg: "阶段序号不合法" });

  const stage = db
    .prepare(
      "SELECT * FROM project_stages WHERE project_id = ? AND stage_order = ?",
    )
    .get(projectId, stageOrder);
  if (!stage) return res.status(404).json({ code: 1, msg: "阶段不存在" });
  if (stage.status === "进行中" || stage.status === "已验收通过") {
    return res.status(400).json({
      code: 1,
      msg: `当前阶段状态为「${stage.status}」，无需重复开工`,
    });
  }
  if (stage.status === "验收不通过") {
    return res
      .status(400)
      .json({ code: 1, msg: "该阶段验收不通过，请先整改后再验收" });
  }

  if (stageOrder > 1) {
    const prevStages = db
      .prepare(
        "SELECT * FROM project_stages WHERE project_id = ? AND stage_order < ? ORDER BY stage_order",
      )
      .all(projectId, stageOrder);
    for (const ps of prevStages) {
      if (ps.status !== "已验收通过") {
        return res.status(400).json({
          code: 1,
          msg: `前置阶段「${ps.stage_name}」状态为「${ps.status}」，未验收通过，不允许开工当前阶段`,
        });
      }
    }
  }

  db.prepare(
    `
    UPDATE project_stages SET status = '进行中', started_at = datetime('now','localtime')
    WHERE id = ?
  `,
  ).run(stage.id);

  res.json({ code: 0, msg: `「${stage.stage_name}」阶段已开工` });
});

router.post("/:id/stages/:stageOrder/inspect", (req, res) => {
  const projectId = req.params.id;
  const stageOrder = parseInt(req.params.stageOrder, 10);
  const { result, remark } = req.body;
  if (!result || !["通过", "不通过"].includes(result)) {
    return res
      .status(400)
      .json({ code: 1, msg: "验收结果不合法，须为：通过/不通过" });
  }
  const project = db
    .prepare("SELECT * FROM projects WHERE id = ?")
    .get(projectId);
  if (!project) return res.status(404).json({ code: 1, msg: "工程不存在" });
  const stage = db
    .prepare(
      "SELECT * FROM project_stages WHERE project_id = ? AND stage_order = ?",
    )
    .get(projectId, stageOrder);
  if (!stage) return res.status(404).json({ code: 1, msg: "阶段不存在" });
  if (stage.status !== "进行中") {
    return res
      .status(400)
      .json({ code: 1, msg: `当前阶段状态为「${stage.status}」，不能验收` });
  }

  if (stageOrder > 1 && result === "通过") {
    const prevStages = db
      .prepare(
        "SELECT * FROM project_stages WHERE project_id = ? AND stage_order < ? ORDER BY stage_order",
      )
      .all(projectId, stageOrder);
    for (const ps of prevStages) {
      if (ps.status !== "已验收通过") {
        return res.status(400).json({
          code: 1,
          msg: `前置阶段「${ps.stage_name}」状态为「${ps.status}」，未验收通过，当前阶段不能验收通过`,
        });
      }
    }
  }

  const newStatus = result === "通过" ? "已验收通过" : "验收不通过";
  db.prepare(
    `
    UPDATE project_stages SET
      status = ?,
      inspected_at = datetime('now','localtime'),
      inspection_result = ?,
      inspection_remark = ?
    WHERE id = ?
  `,
  ).run(newStatus, result, remark || null, stage.id);

  if (stageOrder === 4 && result === "通过") {
    db.prepare("UPDATE projects SET status = '已完工' WHERE id = ?").run(
      projectId,
    );
  }

  res.json({ code: 0, msg: `「${stage.stage_name}」阶段验收${result}` });
});

router.delete("/:id", (req, res) => {
  const exist = db
    .prepare("SELECT * FROM projects WHERE id = ?")
    .get(req.params.id);
  if (!exist) return res.status(404).json({ code: 1, msg: "工程不存在" });
  const tx = db.transaction((pid) => {
    db.prepare("DELETE FROM monitorings WHERE project_id = ?").run(pid);
    db.prepare("DELETE FROM sand_batches WHERE project_id = ?").run(pid);
    db.prepare("DELETE FROM project_stages WHERE project_id = ?").run(pid);
    db.prepare("DELETE FROM projects WHERE id = ?").run(pid);
  });
  tx(req.params.id);
  res.json({ code: 0, msg: "删除成功" });
});

module.exports = router;
