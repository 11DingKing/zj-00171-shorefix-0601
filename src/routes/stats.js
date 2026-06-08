const express = require("express");
const db = require("../db");
const { checkConsecutivePassed } = require("./monitorings");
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

  const stormEventCount = db
    .prepare("SELECT COUNT(*) AS cnt FROM storm_events")
    .get().cnt;
  const assessmentCount = db
    .prepare("SELECT COUNT(*) AS cnt FROM post_disaster_assessments")
    .get().cnt;
  const worseAssessmentCount = db
    .prepare(
      "SELECT COUNT(*) AS cnt FROM post_disaster_assessments WHERE is_worse = 1",
    )
    .get().cnt;
  const postDisasterProjectCount = db
    .prepare(
      "SELECT COUNT(*) AS cnt FROM projects WHERE source = 'post_disaster'",
    )
    .get().cnt;
  const totalAppendVolume = db
    .prepare(
      "SELECT COALESCE(SUM(design_sand_volume - original_design_sand_volume), 0) AS total FROM projects WHERE design_sand_volume > original_design_sand_volume",
    )
    .get().total;
  const postDisasterRepairedLength = db
    .prepare(
      `
    SELECT COALESCE(SUM(s.damage_length), 0) AS total
    FROM shorelines s
    WHERE EXISTS (
      SELECT 1 FROM projects p
      WHERE p.shoreline_id = s.id
        AND p.source = 'post_disaster'
        AND p.status = '已完工'
    )
  `,
    )
    .get().total;

  const shorelines = db
    .prepare(
      `
    SELECT s.*,
      (SELECT COUNT(*) FROM projects WHERE shoreline_id = s.id) AS project_count,
      (SELECT COALESCE(SUM(p.design_sand_volume),0) FROM projects p WHERE p.shoreline_id = s.id) AS design_sand_volume,
      (SELECT COALESCE(SUM(b.volume),0) FROM sand_batches b
        LEFT JOIN projects p ON b.project_id = p.id WHERE p.shoreline_id = s.id) AS actual_sand_volume,
      (SELECT COUNT(*) FROM post_disaster_assessments WHERE shoreline_id = s.id) AS post_disaster_assessment_count,
      (SELECT COALESCE(SUM(p.design_sand_volume - p.original_design_sand_volume), 0)
        FROM projects p WHERE p.shoreline_id = s.id AND p.design_sand_volume > p.original_design_sand_volume) AS post_disaster_append_volume,
      (SELECT COUNT(*) FROM projects p WHERE p.shoreline_id = s.id AND p.source = 'post_disaster') AS post_disaster_project_count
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
    WHERE EXISTS (
      SELECT 1 FROM projects p
      WHERE p.shoreline_id = s.id
        AND p.status = '已完工'
    )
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
      total_storm_events: stormEventCount,
      total_post_disaster_assessments: assessmentCount,
      total_worse_assessments: worseAssessmentCount,
      total_post_disaster_projects: postDisasterProjectCount,
      total_post_disaster_append_volume: totalAppendVolume,
      total_post_disaster_repaired_length: postDisasterRepairedLength,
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
      MAX(CASE WHEN p.status = '已完工' THEN s.damage_length ELSE 0 END) AS repaired_length,
      (SELECT COUNT(*) FROM post_disaster_assessments WHERE shoreline_id = s.id) AS post_disaster_assessment_count,
      (SELECT COUNT(*) FROM projects WHERE shoreline_id = s.id AND source = 'post_disaster') AS post_disaster_project_count,
      COALESCE((SELECT SUM(p2.design_sand_volume - p2.original_design_sand_volume)
        FROM projects p2 WHERE p2.shoreline_id = s.id AND p2.design_sand_volume > p2.original_design_sand_volume), 0) AS post_disaster_append_volume,
      COALESCE((SELECT s2.damage_length FROM shorelines s2
        WHERE s2.id = s.id
          AND EXISTS (
            SELECT 1 FROM projects p3
            WHERE p3.shoreline_id = s2.id
              AND p3.source = 'post_disaster'
              AND p3.status = '已完工'
          )), 0) AS post_disaster_repaired_length
    FROM shorelines s
    LEFT JOIN projects p ON p.shoreline_id = s.id
    GROUP BY s.id
    ORDER BY repaired_length DESC
  `,
    )
    .all();
  res.json({ code: 0, data: rows });
});

router.get("/post-disaster", (req, res) => {
  const stormEvents = db
    .prepare("SELECT * FROM storm_events ORDER BY event_date DESC")
    .all();
  const byEventType = db
    .prepare(
      `
    SELECT event_type, COUNT(*) AS cnt
    FROM storm_events GROUP BY event_type
  `,
    )
    .all();
  const assessmentSummary = db
    .prepare(
      `
    SELECT
      COUNT(*) AS total_assessments,
      SUM(CASE WHEN is_worse = 1 THEN 1 ELSE 0 END) AS worse_count,
      SUM(CASE WHEN is_worse = 0 THEN 1 ELSE 0 END) AS not_worse_count
    FROM post_disaster_assessments
  `,
    )
    .get();
  const byShoreline = db
    .prepare(
      `
    SELECT s.id, s.name,
      (SELECT COUNT(*) FROM post_disaster_assessments WHERE shoreline_id = s.id) AS assessment_count,
      (SELECT COUNT(*) FROM post_disaster_assessments WHERE shoreline_id = s.id AND is_worse = 1) AS worse_count,
      (SELECT COUNT(*) FROM projects WHERE shoreline_id = s.id AND source = 'post_disaster') AS post_disaster_project_count,
      COALESCE((SELECT SUM(p.design_sand_volume) FROM projects p WHERE p.shoreline_id = s.id AND p.source = 'post_disaster'), 0) AS post_disaster_project_volume,
      COALESCE((SELECT SUM(p.design_sand_volume - p.original_design_sand_volume)
        FROM projects p WHERE p.shoreline_id = s.id AND p.design_sand_volume > p.original_design_sand_volume), 0) AS append_volume
    FROM shorelines s
    GROUP BY s.id
    ORDER BY assessment_count DESC
  `,
    )
    .all();
  const postDisasterProjects = db
    .prepare(
      `
    SELECT p.*, s.name AS shoreline_name,
      se.event_name, se.event_type, se.event_date,
      pda.new_assessment_level
    FROM projects p
    LEFT JOIN shorelines s ON p.shoreline_id = s.id
    LEFT JOIN post_disaster_assessments pda ON p.post_disaster_assessment_id = pda.id
    LEFT JOIN storm_events se ON pda.storm_event_id = se.id
    WHERE p.source = 'post_disaster' OR p.design_sand_volume > p.original_design_sand_volume
    ORDER BY p.id DESC
  `,
    )
    .all();

  res.json({
    code: 0,
    data: {
      storm_events: stormEvents,
      by_event_type: byEventType,
      assessment_summary: assessmentSummary,
      by_shoreline: byShoreline,
      post_disaster_projects: postDisasterProjects,
    },
  });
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
    .prepare(
      `
      SELECT p.* FROM projects p
      WHERE p.status = '已完工'
        AND EXISTS (SELECT 1 FROM monitorings m WHERE m.project_id = p.id)
    `,
    )
    .all();

  const details = finishedProjects.map((p) => {
    const stableInfo = checkConsecutivePassed(p.id);
    const total = db
      .prepare("SELECT COUNT(*) AS cnt FROM monitorings WHERE project_id = ?")
      .get(p.id).cnt;
    const passed = db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM monitorings WHERE project_id = ? AND is_passed = 1",
      )
      .get(p.id).cnt;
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
      is_stable: stableInfo.stable,
      consecutive_count: stableInfo.consecutive_count,
      latest_quarters: stableInfo.latest_quarters,
      monitoring_count: stableInfo.count,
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
      stable_standard: "连续两期（季度不间断）监测达标",
      details,
    },
  });
});

router.get("/stage-blocking", (req, res) => {
  const ongoingProjects = db
    .prepare("SELECT * FROM projects WHERE status = '进行中'")
    .all();

  const details = ongoingProjects
    .map((p) => {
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

      const allPassed = stages.every((s) => s.status === "已验收通过");
      if (allPassed) return null;

      let currentStage = null;
      let blockingStage = null;
      let blockingReason = null;

      const activeStages = stages.filter(
        (s) => s.status !== "未开始" && s.status !== "已验收通过",
      );

      if (activeStages.length > 0) {
        activeStages.sort((a, b) => b.stage_order - a.stage_order);
        const latestActive = activeStages[0];
        if (latestActive.status === "进行中") {
          currentStage = latestActive;
        } else if (latestActive.status === "验收不通过") {
          blockingStage = latestActive;
          blockingReason = "验收不通过，待整改";
        }
      } else {
        const passedStages = stages.filter((s) => s.status === "已验收通过");
        if (passedStages.length > 0) {
          passedStages.sort((a, b) => b.stage_order - a.stage_order);
          const lastPassed = passedStages[0];
          if (lastPassed.stage_order < 4) {
            const nextStage = stages.find(
              (s) => s.stage_order === lastPassed.stage_order + 1,
            );
            if (nextStage && nextStage.status !== "已验收通过") {
              blockingReason = `前序阶段已完成，待进入「${nextStage.stage_name}」`;
            }
          }
        } else {
          blockingReason = "工程尚未开工，所有阶段未开始";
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
    })
    .filter((d) => d !== null);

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
      total_ongoing_projects: details.length,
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
        WHERE EXISTS (
          SELECT 1 FROM projects p
          WHERE p.shoreline_id = s.id
            AND p.status = '已完工'
        )) AS total_repaired_length,
      (SELECT COALESCE(SUM(volume),0) FROM sand_batches) AS total_sand_volume,
      (SELECT COUNT(*) FROM storm_events) AS storm_event_count,
      (SELECT COUNT(*) FROM post_disaster_assessments) AS post_disaster_assessment_count,
      (SELECT COUNT(*) FROM post_disaster_assessments WHERE is_worse = 1) AS worse_assessment_count,
      (SELECT COUNT(*) FROM projects WHERE source = 'post_disaster') AS post_disaster_project_count,
      (SELECT COALESCE(SUM(design_sand_volume - original_design_sand_volume), 0)
        FROM projects WHERE design_sand_volume > original_design_sand_volume) AS total_append_volume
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
