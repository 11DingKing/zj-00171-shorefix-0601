const express = require("express");
const db = require("../db");
const router = express.Router();

router.get("/", (req, res) => {
  const { project_id } = req.query;
  let sql = `
    SELECT b.*, p.name AS project_name, s.name AS shoreline_name
    FROM sand_batches b
    LEFT JOIN projects p ON b.project_id = p.id
    LEFT JOIN shorelines s ON p.shoreline_id = s.id
    WHERE 1=1
  `;
  const params = [];
  if (project_id) {
    sql += " AND b.project_id = ?";
    params.push(project_id);
  }
  sql += " ORDER BY b.batch_date DESC, b.id DESC";
  const rows = db.prepare(sql).all(...params);
  res.json({ code: 0, data: rows });
});

router.get("/:id", (req, res) => {
  const row = db
    .prepare(
      `
    SELECT b.*, p.name AS project_name, s.name AS shoreline_name
    FROM sand_batches b
    LEFT JOIN projects p ON b.project_id = p.id
    LEFT JOIN shorelines s ON p.shoreline_id = s.id
    WHERE b.id = ?
  `,
    )
    .get(req.params.id);
  if (!row) return res.status(404).json({ code: 1, msg: "补砂批次不存在" });
  res.json({ code: 0, data: row });
});

router.post("/", (req, res) => {
  const { project_id, volume, sand_source, construction_segment, batch_date } =
    req.body;
  if (
    !project_id ||
    !volume ||
    !sand_source ||
    !construction_segment ||
    !batch_date
  ) {
    return res.status(400).json({ code: 1, msg: "缺失必填字段" });
  }
  const vol = parseFloat(volume);
  if (isNaN(vol) || vol <= 0) {
    return res.status(400).json({ code: 1, msg: "补砂方量必须为正数" });
  }

  const project = db
    .prepare("SELECT * FROM projects WHERE id = ?")
    .get(project_id);
  if (!project) return res.status(404).json({ code: 1, msg: "工程不存在" });

  const sandStage = db
    .prepare(
      "SELECT * FROM project_stages WHERE project_id = ? AND stage_order = 2",
    )
    .get(project_id);
  if (!sandStage || sandStage.status !== "进行中") {
    return res.status(400).json({
      code: 1,
      msg: sandStage
        ? `当前补砂施工阶段状态为「${sandStage.status}」，不可录入补砂批次`
        : "补砂施工阶段未找到",
    });
  }

  const usedVolume = db
    .prepare(
      "SELECT COALESCE(SUM(volume), 0) AS used FROM sand_batches WHERE project_id = ?",
    )
    .get(project_id).used;
  const designVolume = parseFloat(project.design_sand_volume) || 0;
  if (designVolume > 0 && usedVolume + vol > designVolume) {
    return res.status(400).json({
      code: 1,
      msg: `补砂方量超限！设计总方量 ${designVolume}m³，已累计 ${usedVolume}m³，本次申请 ${vol}m³，超出 ${(usedVolume + vol - designVolume).toFixed(2)}m³`,
    });
  }

  const info = db
    .prepare(
      `
    INSERT INTO sand_batches (project_id, volume, sand_source, construction_segment, batch_date)
    VALUES (?, ?, ?, ?, ?)
  `,
    )
    .run(project_id, vol, sand_source, construction_segment, batch_date);

  res.json({
    code: 0,
    data: {
      id: info.lastInsertRowid,
      accumulated_volume: usedVolume + vol,
      remaining_volume: designVolume - (usedVolume + vol),
    },
  });
});

router.put("/:id", (req, res) => {
  const exist = db
    .prepare("SELECT * FROM sand_batches WHERE id = ?")
    .get(req.params.id);
  if (!exist) return res.status(404).json({ code: 1, msg: "补砂批次不存在" });

  const { volume, sand_source, construction_segment, batch_date } = req.body;
  const project = db
    .prepare("SELECT * FROM projects WHERE id = ?")
    .get(exist.project_id);
  if (volume !== undefined) {
    const vol = parseFloat(volume);
    if (isNaN(vol) || vol <= 0)
      return res.status(400).json({ code: 1, msg: "补砂方量必须为正数" });
    const usedVolume = db
      .prepare(
        "SELECT COALESCE(SUM(volume), 0) AS used FROM sand_batches WHERE project_id = ? AND id != ?",
      )
      .get(exist.project_id, req.params.id).used;
    const designVolume = parseFloat(project.design_sand_volume) || 0;
    if (designVolume > 0 && usedVolume + vol > designVolume) {
      return res.status(400).json({
        code: 1,
        msg: `修改后方量超限！设计总方量 ${designVolume}m³，其余批次累计 ${usedVolume}m³，本次 ${vol}m³，超出 ${(usedVolume + vol - designVolume).toFixed(2)}m³`,
      });
    }
  }

  db.prepare(
    `
    UPDATE sand_batches SET
      volume = COALESCE(?, volume),
      sand_source = COALESCE(?, sand_source),
      construction_segment = COALESCE(?, construction_segment),
      batch_date = COALESCE(?, batch_date)
    WHERE id = ?
  `,
  ).run(volume, sand_source, construction_segment, batch_date, req.params.id);
  res.json({ code: 0, msg: "更新成功" });
});

router.delete("/:id", (req, res) => {
  const exist = db
    .prepare("SELECT * FROM sand_batches WHERE id = ?")
    .get(req.params.id);
  if (!exist) return res.status(404).json({ code: 1, msg: "补砂批次不存在" });
  db.prepare("DELETE FROM sand_batches WHERE id = ?").run(req.params.id);
  res.json({ code: 0, msg: "删除成功" });
});

module.exports = router;
