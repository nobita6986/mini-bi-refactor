import assert from "node:assert/strict";
import test from "node:test";

import { foldVietnameseSearchText } from "./catalog-search.ts";
import { filterActiveProjects } from "../admin/project-team-scope-ui-model.ts";
import { filterProjects } from "./project-operations-model.ts";
import { matchTypeaheadIds } from "./typeahead.ts";

test("Vietnamese search helpers match Tú, TÚ, tu, ĐỨC, đức, duc identically", () => {
  assert.equal(foldVietnameseSearchText("  Nguyễn   ĐỨC   TÚ "), "nguyen duc tu");
  assert.equal(foldVietnameseSearchText("Tú"), foldVietnameseSearchText("TÚ"));
  assert.equal(foldVietnameseSearchText("Tú"), foldVietnameseSearchText("tu"));

  const projects = [
    { project_id: "PRJ-BN", display_name: "Dự án Bắc Ninh – Quế Võ", active: true, status: "ACTIVE" },
    { project_id: "PRJ-VP", display_name: "Công ty ĐÔNG ÁNH Vĩnh Phúc", active: true, status: "ACTIVE" },
  ];
  for (const q of ["Bắc", "BẮC", "bac", "quế võ", "QUE VO"]) {
    assert.deepEqual(
      filterActiveProjects(projects, q).map((p) => p.project_id),
      ["PRJ-BN"],
    );
    assert.deepEqual(
      filterProjects(projects, q, "active").map((p) => p.project_id),
      ["PRJ-BN"],
    );
  }
  for (const q of ["Đông Ánh", "đông ánh", "dong anh", "DONG ANH"]) {
    assert.deepEqual(
      filterActiveProjects(projects, q).map((p) => p.project_id),
      ["PRJ-VP"],
    );
  }

  const options = [
    { id: "u1", label: "NGUYỄN ĐỨC TÚ", groupLabel: "Đội Tuyển Bắc Ninh" },
    { id: "u2", label: "Trần Thị Lan", groupLabel: "Phòng Kế toán" },
  ];
  for (const q of ["Tú", "TÚ", "tú", "tu", "ĐỨC", "đức", "duc", "bac ninh", "BẮC NINH"]) {
    assert.deepEqual(matchTypeaheadIds(options, q), ["u1"]);
  }
});
