const express = require("express");
const db = require("../db");
const { STAGES, LEVEL_WEIGHT } = require("../db/init");
const router = express.Router();

const VALID_EVENT_TYPES = ["台风", "风暴潮"];
const VALID_DAMAGE_TYPES = ["滩面萎缩", "岸线退化", "危岩裸露"];
const VALID_LEVELS = ["轻度", "中度", "重度", "极严重"];
const VALID_PROJECT_TYPES = ["补砂", "植被固沙", "危岩防护"];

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

function isLevelWorse(newLevel, oldLevel) {
  return (LEVEL_WEIGHT[newLevel] || 0) > (LEVEL_WEIGHT[oldLevel] || 0);
}

// ==================== 过境事件 ====================

router.get("/storm-events", (req, res) => {
  const { event_type } = req.query;
  let sql = "SELECT * FROM storm_events WHERE 1=1";
  const params = [];
  if (event_type) {
    sql += " AND event_type = ?";
    params.push(event_type);
  }
  sql += " ORDER BY event_date DESC, id DESC";
  const rows = db.prepare(sql).all(...params);
  res.json({ code: 0, data: rows });
});

router.get("/storm-events/:id", (req, res) => {
  const event = db
    .prepare("SELECT * FROM storm_events WHERE id = ?")
    .get(req.params.id);
  if (!event) return res.status(404).json({ code: 1, msg: "过境事件不存在" });
  const shorelines = db
    .prepare(
      `
    SELECT ses.*, s.name AS shoreline_name, s.damage_type, s.damage_length, s.assessment_level
    FROM storm_event_shorelines ses
    LEFT JOIN shorelines s ON ses.shoreline_id = s.id
    WHERE ses.storm_event_id = ?
    ORDER BY ses.id
  `,
    )
    .all(req.params.id);
  const assessments = db
    .prepare(
      `
    SELECT pda.*, s.name AS shoreline_name
    FROM post_disaster_assessments pda
    LEFT JOIN shorelines s ON pda.shoreline_id = s.id
    WHERE pda.storm_event_id = ?
    ORDER BY pda.id
  `,
    )
    .all(req.params.id);
  res.json({ code: 0, data: { ...event, affected_shorelines: shorelines, assessments } });
});

router.post("/storm-events", (req, res) => {
  const { event_type, event_name, event_date, remark, shoreline_ids } = req.body;
  if (!event_type || !event_name || !event_date) {
    return res.status(400).json({ code: 1, msg: "缺失必填字段" });
  }
  if (!VALID_EVENT_TYPES.includes(event_type)) {
    return res
      .status(400)
      .json({ code: 1, msg: "事件类型不合法，须为：台风/风暴潮" });
  }

  const tx = db.transaction(() => {
    const info = db
      .prepare(
        `
      INSERT INTO storm_events (event_type, event_name, event_date, remark)
      VALUES (?, ?, ?, ?)
    `,
      )
      .run(event_type, event_name, event_date, remark || null);

    const eventId = info.lastInsertRowid;

    if (Array.isArray(shoreline_ids) && shoreline_ids.length > 0) {
      const insertLink = db.prepare(`
        INSERT INTO storm_event_shorelines (storm_event_id, shoreline_id, affected_length)
        VALUES (?, ?, ?)
      `);
      for (const item of shoreline_ids) {
        let sid, affectedLen;
        if (typeof item === "object" && item !== null) {
          sid = item.shoreline_id;
          affectedLen = item.affected_length || null;
        } else {
          sid = item;
          affectedLen = null;
        }
        const shoreline = db
          .prepare("SELECT * FROM shorelines WHERE id = ?")
          .get(sid);
        if (!shoreline) continue;
        insertLink.run(eventId, sid, affectedLen);
      }
    }

    return eventId;
  });

  const eventId = tx();
  res.json({ code: 0, data: { id: eventId } });
});

router.put("/storm-events/:id", (req, res) => {
  const exist = db
    .prepare("SELECT * FROM storm_events WHERE id = ?")
    .get(req.params.id);
  if (!exist) return res.status(404).json({ code: 1, msg: "过境事件不存在" });
  const { event_type, event_name, event_date, remark } = req.body;
  if (event_type && !VALID_EVENT_TYPES.includes(event_type)) {
    return res.status(400).json({ code: 1, msg: "事件类型不合法" });
  }
  db.prepare(
    `
    UPDATE storm_events SET
      event_type = COALESCE(?, event_type),
      event_name = COALESCE(?, event_name),
      event_date = COALESCE(?, event_date),
      remark = COALESCE(?, remark)
    WHERE id = ?
  `,
  ).run(event_type, event_name, event_date, remark, req.params.id);
  res.json({ code: 0, msg: "更新成功" });
});

router.post("/storm-events/:id/shorelines", (req, res) => {
  const event = db
    .prepare("SELECT * FROM storm_events WHERE id = ?")
    .get(req.params.id);
  if (!event) return res.status(404).json({ code: 1, msg: "过境事件不存在" });
  const { shoreline_ids } = req.body;
  if (!Array.isArray(shoreline_ids)) {
    return res.status(400).json({ code: 1, msg: "shoreline_ids 必须是数组" });
  }

  const tx = db.transaction(() => {
    db.prepare("DELETE FROM storm_event_shorelines WHERE storm_event_id = ?").run(
      req.params.id,
    );
    const insertLink = db.prepare(`
      INSERT INTO storm_event_shorelines (storm_event_id, shoreline_id, affected_length)
      VALUES (?, ?, ?)
    `);
    for (const item of shoreline_ids) {
      let sid, affectedLen;
      if (typeof item === "object" && item !== null) {
        sid = item.shoreline_id;
        affectedLen = item.affected_length || null;
      } else {
        sid = item;
        affectedLen = null;
      }
      const shoreline = db.prepare("SELECT * FROM shorelines WHERE id = ?").get(sid);
      if (!shoreline) continue;
      insertLink.run(req.params.id, sid, affectedLen);
    }
  });
  tx();
  res.json({ code: 0, msg: "受影响岸段已更新" });
});

router.delete("/storm-events/:id", (req, res) => {
  const exist = db
    .prepare("SELECT * FROM storm_events WHERE id = ?")
    .get(req.params.id);
  if (!exist) return res.status(404).json({ code: 1, msg: "过境事件不存在" });
  const tx = db.transaction((eid) => {
    db.prepare("DELETE FROM post_disaster_assessments WHERE storm_event_id = ?").run(eid);
    db.prepare("DELETE FROM storm_event_shorelines WHERE storm_event_id = ?").run(eid);
    db.prepare("DELETE FROM storm_events WHERE id = ?").run(eid);
  });
  tx(req.params.id);
  res.json({ code: 0, msg: "删除成功" });
});

// ==================== 灾后复评 ====================

router.get("/assessments", (req, res) => {
  const { storm_event_id, shoreline_id, is_worse } = req.query;
  let sql = `
    SELECT pda.*,
      se.event_type, se.event_name, se.event_date,
      s.name AS shoreline_name
    FROM post_disaster_assessments pda
    LEFT JOIN storm_events se ON pda.storm_event_id = se.id
    LEFT JOIN shorelines s ON pda.shoreline_id = s.id
    WHERE 1=1
  `;
  const params = [];
  if (storm_event_id) {
    sql += " AND pda.storm_event_id = ?";
    params.push(storm_event_id);
  }
  if (shoreline_id) {
    sql += " AND pda.shoreline_id = ?";
    params.push(shoreline_id);
  }
  if (is_worse !== undefined) {
    sql += " AND pda.is_worse = ?";
    params.push(is_worse ? 1 : 0);
  }
  sql += " ORDER BY pda.id DESC";
  const rows = db.prepare(sql).all(...params);
  res.json({ code: 0, data: rows });
});

router.get("/assessments/:id", (req, res) => {
  const assessment = db
    .prepare(
      `
    SELECT pda.*,
      se.event_type, se.event_name, se.event_date,
      s.name AS shoreline_name
    FROM post_disaster_assessments pda
    LEFT JOIN storm_events se ON pda.storm_event_id = se.id
    LEFT JOIN shorelines s ON pda.shoreline_id = s.id
    WHERE pda.id = ?
  `,
    )
    .get(req.params.id);
  if (!assessment)
    return res.status(404).json({ code: 1, msg: "复评记录不存在" });
  const relatedProjects = db
    .prepare(
      `
    SELECT * FROM projects
    WHERE post_disaster_assessment_id = ?
    ORDER BY id DESC
  `,
    )
    .all(req.params.id);
  res.json({ code: 0, data: { ...assessment, related_projects: relatedProjects } });
});

router.post("/assessments", (req, res) => {
  const {
    storm_event_id,
    shoreline_id,
    new_damage_type,
    new_assessment_level,
    remark,
  } = req.body;

  if (!storm_event_id || !shoreline_id || !new_damage_type || !new_assessment_level) {
    return res.status(400).json({ code: 1, msg: "缺失必填字段" });
  }
  if (!VALID_DAMAGE_TYPES.includes(new_damage_type)) {
    return res
      .status(400)
      .json({ code: 1, msg: "受损类型不合法，须为：滩面萎缩/岸线退化/危岩裸露" });
  }
  if (!VALID_LEVELS.includes(new_assessment_level)) {
    return res
      .status(400)
      .json({ code: 1, msg: "评估等级不合法，须为：轻度/中度/重度/极严重" });
  }

  const event = db.prepare("SELECT * FROM storm_events WHERE id = ?").get(storm_event_id);
  if (!event) return res.status(404).json({ code: 1, msg: "过境事件不存在" });

  const shoreline = db.prepare("SELECT * FROM shorelines WHERE id = ?").get(shoreline_id);
  if (!shoreline) return res.status(404).json({ code: 1, msg: "岸线档案不存在" });

  const inEvent = db
    .prepare(
      "SELECT * FROM storm_event_shorelines WHERE storm_event_id = ? AND shoreline_id = ?",
    )
    .get(storm_event_id, shoreline_id);
  if (!inEvent) {
    return res
      .status(400)
      .json({ code: 1, msg: "该岸段不在此过境事件的受影响范围内" });
  }

  const originalDamageType = shoreline.original_damage_type || shoreline.damage_type;
  const originalLevel = shoreline.original_assessment_level || shoreline.assessment_level;
  const worse = isLevelWorse(new_assessment_level, originalLevel) ? 1 : 0;

  const tx = db.transaction(() => {
    const info = db
      .prepare(
        `
      INSERT INTO post_disaster_assessments
        (storm_event_id, shoreline_id, original_damage_type, original_assessment_level,
         new_damage_type, new_assessment_level, is_worse, remark)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `,
      )
      .run(
        storm_event_id,
        shoreline_id,
        originalDamageType,
        originalLevel,
        new_damage_type,
        new_assessment_level,
        worse,
        remark || null,
      );

    db.prepare(
      `
      UPDATE shorelines SET
        damage_type = ?,
        assessment_level = ?
      WHERE id = ?
    `,
    ).run(new_damage_type, new_assessment_level, shoreline_id);

    return { assessmentId: info.lastInsertRowid, is_worse: worse };
  });

  const result = tx();
  res.json({
    code: 0,
    data: {
      id: result.assessmentId,
      is_worse: result.is_worse === 1,
      original: {
        damage_type: originalDamageType,
        assessment_level: originalLevel,
      },
      new: {
        damage_type: new_damage_type,
        assessment_level: new_assessment_level,
      },
      hint:
        result.is_worse === 1
          ? "复评等级比建档时更严重，建议追加修复工程或调整在建工程设计方量"
          : "复评等级未超过建档等级，无需追加工程",
    },
  });
});

router.put("/assessments/:id", (req, res) => {
  const exist = db
    .prepare("SELECT * FROM post_disaster_assessments WHERE id = ?")
    .get(req.params.id);
  if (!exist)
    return res.status(404).json({ code: 1, msg: "复评记录不存在" });
  const { new_damage_type, new_assessment_level, remark } = req.body;
  if (new_damage_type && !VALID_DAMAGE_TYPES.includes(new_damage_type)) {
    return res.status(400).json({ code: 1, msg: "受损类型不合法" });
  }
  if (new_assessment_level && !VALID_LEVELS.includes(new_assessment_level)) {
    return res.status(400).json({ code: 1, msg: "评估等级不合法" });
  }

  const finalDamageType = new_damage_type || exist.new_damage_type;
  const finalLevel = new_assessment_level || exist.new_assessment_level;
  const worse = isLevelWorse(finalLevel, exist.original_assessment_level) ? 1 : 0;

  const tx = db.transaction(() => {
    db.prepare(
      `
      UPDATE post_disaster_assessments SET
        new_damage_type = COALESCE(?, new_damage_type),
        new_assessment_level = COALESCE(?, new_assessment_level),
        is_worse = ?,
        remark = COALESCE(?, remark)
      WHERE id = ?
    `,
    ).run(new_damage_type, new_assessment_level, worse, remark, req.params.id);

    db.prepare(
      `
      UPDATE shorelines SET
        damage_type = ?,
        assessment_level = ?
      WHERE id = ?
    `,
    ).run(finalDamageType, finalLevel, exist.shoreline_id);
  });
  tx();
  res.json({ code: 0, msg: "更新成功", data: { is_worse: worse === 1 } });
});

router.delete("/assessments/:id", (req, res) => {
  const exist = db
    .prepare("SELECT * FROM post_disaster_assessments WHERE id = ?")
    .get(req.params.id);
  if (!exist)
    return res.status(404).json({ code: 1, msg: "复评记录不存在" });
  const relatedProjectCount = db
    .prepare(
      "SELECT COUNT(*) AS cnt FROM projects WHERE post_disaster_assessment_id = ?",
    )
    .get(req.params.id).cnt;
  if (relatedProjectCount > 0) {
    return res.status(400).json({
      code: 1,
      msg: `该复评下关联了 ${relatedProjectCount} 个修复工程，请先删除关联工程`,
    });
  }
  db.prepare("DELETE FROM post_disaster_assessments WHERE id = ?").run(
    req.params.id,
  );
  res.json({ code: 0, msg: "删除成功" });
});

// ==================== 追加工程 / 追加方量 ====================

function advanceMonitoringForShoreline(shorelineId) {
  const projects = db
    .prepare(
      `SELECT * FROM projects WHERE shoreline_id = ? AND status = '已完工'`,
    )
    .all(shorelineId);
  const result = [];
  for (const p of projects) {
    const monitorings = db
      .prepare(
        "SELECT * FROM monitorings WHERE project_id = ? ORDER BY monitor_date DESC, id DESC",
      )
      .all(p.id);
    if (monitorings.length > 0) {
      const latest = monitorings[0];
      result.push({
        project_id: p.id,
        project_name: p.name,
        latest_monitoring: latest,
        message: `已确认 ${p.name} 的最新一期监测（${latest.quarter}），下一期季度监测计划应提前执行`,
      });
    }
  }
  return result;
}

router.post("/assessments/:id/add-project", (req, res) => {
  const assessment = db
    .prepare("SELECT * FROM post_disaster_assessments WHERE id = ?")
    .get(req.params.id);
  if (!assessment)
    return res.status(404).json({ code: 1, msg: "复评记录不存在" });
  if (assessment.is_worse !== 1) {
    return res
      .status(400)
      .json({ code: 1, msg: "该复评记录等级未加重，不需追加工程" });
  }

  const { project_type, name, design_sand_volume } = req.body;
  if (!project_type || !name) {
    return res.status(400).json({ code: 1, msg: "缺失必填字段" });
  }
  if (!VALID_PROJECT_TYPES.includes(project_type)) {
    return res
      .status(400)
      .json({ code: 1, msg: "工程类型不合法，须为：补砂/植被固沙/危岩防护" });
  }

  const tx = db.transaction(() => {
    const info = db
      .prepare(
        `
      INSERT INTO projects
        (shoreline_id, project_type, name, design_sand_volume, original_design_sand_volume,
         source, post_disaster_assessment_id, status)
      VALUES (?, ?, ?, ?, ?, 'post_disaster', ?, '进行中')
    `,
      )
      .run(
        assessment.shoreline_id,
        project_type,
        name,
        design_sand_volume || 0,
        design_sand_volume || 0,
        assessment.id,
      );
    createStagesForProject(info.lastInsertRowid);
    const monitoringAdvice = advanceMonitoringForShoreline(assessment.shoreline_id);
    return { projectId: info.lastInsertRowid, monitoringAdvice };
  });

  const result = tx();
  res.json({
    code: 0,
    data: {
      id: result.projectId,
      source: "post_disaster",
      stage_gate_required: true,
      monitoring_advance_advice: result.monitoringAdvice,
    },
  });
});

router.post("/assessments/:id/append-volume", (req, res) => {
  const assessment = db
    .prepare("SELECT * FROM post_disaster_assessments WHERE id = ?")
    .get(req.params.id);
  if (!assessment)
    return res.status(404).json({ code: 1, msg: "复评记录不存在" });
  if (assessment.is_worse !== 1) {
    return res
      .status(400)
      .json({ code: 1, msg: "该复评记录等级未加重，不需追加方量" });
  }

  const { project_id, append_volume } = req.body;
  if (!project_id || !append_volume) {
    return res.status(400).json({ code: 1, msg: "缺失必填字段" });
  }
  const vol = parseFloat(append_volume);
  if (isNaN(vol) || vol <= 0) {
    return res.status(400).json({ code: 1, msg: "追立方量必须为正数" });
  }

  const project = db.prepare("SELECT * FROM projects WHERE id = ?").get(project_id);
  if (!project) return res.status(404).json({ code: 1, msg: "工程不存在" });
  if (project.shoreline_id !== assessment.shoreline_id) {
    return res
      .status(400)
      .json({ code: 1, msg: "该工程不归属此复评对应的岸段" });
  }
  if (project.status !== "进行中") {
    return res
      .status(400)
      .json({ code: 1, msg: "仅进行中的工程可追加设计方量" });
  }

  const tx = db.transaction(() => {
    const newDesign = (parseFloat(project.design_sand_volume) || 0) + vol;
    db.prepare(
      `
      UPDATE projects SET
        design_sand_volume = ?,
        post_disaster_assessment_id = COALESCE(post_disaster_assessment_id, ?)
      WHERE id = ?
    `,
    ).run(newDesign, assessment.id, project_id);
    const monitoringAdvice = advanceMonitoringForShoreline(assessment.shoreline_id);
    return { newDesign, monitoringAdvice };
  });

  const result = tx();
  res.json({
    code: 0,
    data: {
      project_id,
      append_volume: vol,
      new_design_sand_volume: result.newDesign,
      monitoring_advance_advice: result.monitoringAdvice,
    },
  });
});

module.exports = router;
module.exports.isLevelWorse = isLevelWorse;
module.exports.advanceMonitoringForShoreline = advanceMonitoringForShoreline;
