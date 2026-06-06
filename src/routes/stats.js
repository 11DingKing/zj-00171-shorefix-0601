const express = require("express");
const db = require("../db");
const router = express.Router();

router.get("/overview", (req, res) => {
  const shorelineCount = db
    .prepare("SELECT COUNT(*) AS cnt FROM shorelines")
    .get().cnt;
  const projectCount = db
    .prepare("SELECT COUNT(*) AS cnt FROM projects")
    .get().cnt;
  const finishedProjectCount = db
    .prepare("SELECT COUNT(*) AS cnt FROM projects WHERE status = '已完工'")
    .get().cnt;
  const ongoingProjectCount = db
    .prepare("SELECT COUNT(*) AS cnt FROM projects WHERE status = '进行中'")
    .get().cnt;
  const totalSandVolume = db
    .prepare("SELECT COALESCE(SUM(volume), 0) AS total FROM sand_batches")
    .get().total;
  const totalDesignVolume = db
    .prepare(
      "SELECT COALESCE(SUM(design_sand_volume), 0) AS total FROM projects",
    )
    .get().total;

  const shorelines = db
    .prepare(
      `
    SELECT s.*,
      (SELECT COUNT(*) FROM projects WHERE shoreline_id = s.id) AS project_count,
      (SELECT COALESCE(SUM(p.design_sand_volume),0) FROM projects p WHERE p.shoreline_id = s.id) AS design_sand_volume,
      (SELECT COALESCE(SUM(b.volume),0) FROM sand_batches b
        LEFT JOIN projects p ON b.project_id = p.id WHERE p.shoreline_id = s.id) AS actual_sand_volume
    FROM shorelines s
    ORDER BY s.id
  `,
    )
    .all();

  const repairedLength = db
    .prepare(
      `
    SELECT COALESCE(SUM(s.damage_length),0) AS total
    FROM shorelines s
    INNER JOIN projects p ON p.shoreline_id = s.id AND p.status = '已完工'
  `,
    )
    .get().total;

  const totalDamageLength = db
    .prepare("SELECT COALESCE(SUM(damage_length),0) AS total FROM shorelines")
    .get().total;

  res.json({
    code: 0,
    data: {
      total_shorelines: shorelineCount,
      total_projects: projectCount,
      finished_projects: finishedProjectCount,
      ongoing_projects: ongoingProjectCount,
      total_damage_length: totalDamageLength,
      total_repaired_length: repairedLength,
      total_design_sand_volume: totalDesignVolume,
      total_actual_sand_volume: totalSandVolume,
      shoreline_details: shorelines,
    },
  });
});

router.get("/shoreline-repair-length", (req, res) => {
  const rows = db
    .prepare(
      `
    SELECT s.id, s.name, s.damage_type, s.damage_length, s.assessment_level,
      COUNT(p.id) AS project_count,
      SUM(CASE WHEN p.status = '已完工' THEN 1 ELSE 0 END) AS finished_project_count,
      COALESCE(SUM(CASE WHEN p.status = '已完工' THEN s.damage_length ELSE 0 END), 0) AS repaired_length
    FROM shorelines s
    LEFT JOIN projects p ON p.shoreline_id = s.id
    GROUP BY s.id
    ORDER BY repaired_length DESC
  `,
    )
    .all();
  res.json({ code: 0, data: rows });
});

router.get("/sand-volume", (req, res) => {
  const byProject = db
    .prepare(
      `
    SELECT p.id, p.name, p.project_type, p.status, p.design_sand_volume,
      COALESCE(SUM(b.volume), 0) AS actual_volume,
      (p.design_sand_volume - COALESCE(SUM(b.volume), 0)) AS remaining_volume,
      s.name AS shoreline_name
    FROM projects p
    LEFT JOIN sand_batches b ON b.project_id = p.id
    LEFT JOIN shorelines s ON p.shoreline_id = s.id
    GROUP BY p.id
    ORDER BY actual_volume DESC
  `,
    )
    .all();

  const byShoreline = db
    .prepare(
      `
    SELECT s.id, s.name,
      COALESCE(SUM(p.design_sand_volume), 0) AS total_design,
      COALESCE(SUM(b.volume), 0) AS total_actual
    FROM shorelines s
    LEFT JOIN projects p ON p.shoreline_id = s.id
    LEFT JOIN sand_batches b ON b.project_id = p.id
    GROUP BY s.id
    ORDER BY total_actual DESC
  `,
    )
    .all();

  res.json({
    code: 0,
    data: {
      by_project: byProject,
      by_shoreline: byShoreline,
      summary: {
        total_design: byShoreline.reduce((s, r) => s + r.total_design, 0),
        total_actual: byShoreline.reduce((s, r) => s + r.total_actual, 0),
      },
    },
  });
});

router.get("/pass-rate", (req, res) => {
  const finishedProjects = db
    .prepare("SELECT * FROM projects WHERE status = '已完工'")
    .all();

  const details = finishedProjects.map((p) => {
    const recent = db
      .prepare(
        `
      SELECT is_passed FROM monitorings
      WHERE project_id = ? ORDER BY monitor_date DESC, id DESC LIMIT 2
    `,
      )
      .all(p.id);
    const total = db
      .prepare("SELECT COUNT(*) AS cnt FROM monitorings WHERE project_id = ?")
      .get(p.id).cnt;
    const passed = db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM monitorings WHERE project_id = ? AND is_passed = 1",
      )
      .get(p.id).cnt;
    const isStable =
      recent.length >= 2 &&
      recent[0].is_passed === 1 &&
      recent[1].is_passed === 1;
    const shoreline = db
      .prepare("SELECT name FROM shorelines WHERE id = ?")
      .get(p.shoreline_id);
    return {
      project_id: p.id,
      project_name: p.name,
      shoreline_name: shoreline ? shoreline.name : null,
      total_monitorings: total,
      passed_count: passed,
      single_pass_rate:
        total > 0 ? Number(((passed / total) * 100).toFixed(2)) : 0,
      is_stable: isStable,
      monitoring_count: recent.length,
    };
  });

  const stableCount = details.filter((d) => d.is_stable).length;
  const totalCount = details.length;
  const stableRate =
    totalCount > 0 ? Number(((stableCount / totalCount) * 100).toFixed(2)) : 0;
  const avgSinglePassRate =
    totalCount > 0
      ? Number(
          (
            details.reduce((s, d) => s + d.single_pass_rate, 0) / totalCount
          ).toFixed(2),
        )
      : 0;

  res.json({
    code: 0,
    data: {
      total_finished_projects: totalCount,
      stable_projects: stableCount,
      unstable_projects: totalCount - stableCount,
      stable_rate: stableRate,
      average_single_pass_rate: avgSinglePassRate,
      pass_standard: "滩面宽度≥25m 且 抵御风浪评分≥70分",
      stable_standard: "连续两期监测达标",
      details,
    },
  });
});

router.get("/stage-blocking", (req, res) => {
  const ongoingProjects = db
    .prepare("SELECT * FROM projects WHERE status = '进行中'")
    .all();

  const details = ongoingProjects.map((p) => {
    const stages = db
      .prepare(
        "SELECT * FROM project_stages WHERE project_id = ? ORDER BY stage_order",
      )
      .all(p.id);
    const shoreline = db
      .prepare(
        "SELECT name, damage_type, assessment_level FROM shorelines WHERE id = ?",
      )
      .get(p.shoreline_id);

    let currentStage = null;
    let blockingStage = null;
    let blockingReason = null;

    for (let i = 0; i < stages.length; i++) {
      if (stages[i].status === "进行中") {
        currentStage = stages[i];
        break;
      }
      if (stages[i].status === "验收不通过") {
        blockingStage = stages[i];
        blockingReason = "验收不通过，待整改";
        break;
      }
      if (stages[i].status === "未开始") {
        currentStage = null;
        if (i > 0) {
          const prev = stages[i - 1];
          if (prev.status !== "已验收通过") {
            blockingStage = prev;
            blockingReason = `前一阶段「${prev.stage_name}」状态为「${prev.status}」`;
          }
        }
        break;
      }
    }

    return {
      project_id: p.id,
      project_name: p.name,
      project_type: p.project_type,
      shoreline_name: shoreline ? shoreline.name : null,
      damage_type: shoreline ? shoreline.damage_type : null,
      assessment_level: shoreline ? shoreline.assessment_level : null,
      current_stage: currentStage
        ? {
            order: currentStage.stage_order,
            name: currentStage.stage_name,
            status: currentStage.status,
          }
        : null,
      blocking_stage: blockingStage
        ? {
            order: blockingStage.stage_order,
            name: blockingStage.stage_name,
            status: blockingStage.status,
          }
        : null,
      blocking_reason: blockingReason,
      all_stages: stages.map((s) => ({
        order: s.stage_order,
        name: s.stage_name,
        status: s.status,
      })),
    };
  });

  const stageCounter = {};
  const blockCounter = {};
  ["方案设计", "补砂施工", "植被栽种", "验收监测"].forEach((n) => {
    stageCounter[n] = 0;
    blockCounter[n] = 0;
  });

  details.forEach((d) => {
    if (d.current_stage) stageCounter[d.current_stage.name]++;
    if (d.blocking_stage) blockCounter[d.blocking_stage.name]++;
  });

  res.json({
    code: 0,
    data: {
      total_ongoing_projects: ongoingProjects.length,
      in_stage_count: stageCounter,
      blocking_stage_count: blockCounter,
      details,
    },
  });
});

router.get("/dashboard", (req, res) => {
  const overview = db
    .prepare(
      `
    SELECT
      (SELECT COUNT(*) FROM shorelines) AS shoreline_count,
      (SELECT COUNT(*) FROM projects) AS project_count,
      (SELECT COUNT(*) FROM projects WHERE status = '已完工') AS finished_count,
      (SELECT COUNT(*) FROM projects WHERE status = '进行中') AS ongoing_count,
      (SELECT COALESCE(SUM(damage_length),0) FROM shorelines) AS total_damage_length,
      (SELECT COALESCE(SUM(s.damage_length),0) FROM shorelines s
        INNER JOIN projects p ON p.shoreline_id = s.id AND p.status = '已完工') AS total_repaired_length,
      (SELECT COALESCE(SUM(volume),0) FROM sand_batches) AS total_sand_volume
  `,
    )
    .get();

  const damageTypeStats = db
    .prepare(
      `
    SELECT damage_type, COUNT(*) AS cnt, COALESCE(SUM(damage_length),0) AS total_length
    FROM shorelines GROUP BY damage_type
  `,
    )
    .all();

  const projectTypeStats = db
    .prepare(
      `
    SELECT project_type, status, COUNT(*) AS cnt
    FROM projects GROUP BY project_type, status
  `,
    )
    .all();

  res.json({
    code: 0,
    data: {
      ...overview,
      damage_type_stats: damageTypeStats,
      project_type_stats: projectTypeStats,
    },
  });
});

module.exports = router;
