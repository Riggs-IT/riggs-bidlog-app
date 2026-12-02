from pathlib import Path
import unittest
import re


ROOT = Path(__file__).resolve().parents[1]


class ActiveProjectStaffingWiringTests(unittest.TestCase):
    def test_backend_data_api_calls_resource_schedule(self):
        source = (ROOT / "backend/app/data_api.py").read_text()
        self.assertIn(
            'f"/v1/jobs/{job_list_id}/resource-schedule"',
            source,
        )

    def test_backend_proxy_exposes_resource_schedule(self):
        source = (ROOT / "backend/app/main.py").read_text()
        self.assertIn(
            '"/api/active-projects/{job_list_id}/resource-schedule"',
            source,
        )
        self.assertIn("get_active_project_resource_schedule", source)

    def test_frontend_loads_resource_schedule_with_read_only_availability(self):
        drawer = (
            ROOT
            / "frontend/src/ActiveProjectEditDrawer.jsx"
        ).read_text()

        self.assertIn(
            '`/api/active-projects/${jobListId}/resource-schedule`',
            drawer,
        )
        self.assertIn("<ProjectFieldTeam", drawer)
        self.assertNotIn("const writeStaffing = useCallback", drawer)
        self.assertNotIn("onWrite={writeStaffing}", drawer)
        self.assertNotIn(
            "writeEnabled={Number(jobListId) === 24}",
            drawer,
        )
        self.assertNotIn("previewMode", drawer)

    def test_project_team_owns_field_staffing_without_duplicate_super(self):
        drawer = (
            ROOT / "frontend/src/ActiveProjectEditDrawer.jsx"
        ).read_text()
        office_team = (
            ROOT / "frontend/src/ActiveProjectTeamSections.jsx"
        ).read_text()
        organizer = (
            ROOT / "frontend/src/ActiveProjectStaffingOrganizer.jsx"
        ).read_text()

        # Both Active Project lifecycles use the shared descriptor-driven UI.
        # Keep field staffing and Additional Members on their independent lanes.
        pending = (ROOT / "frontend/src/UnnumberedProjectEditor.jsx").read_text()
        for editor in (drawer, pending):
            self.assertIn("<ActiveProjectOfficeTeam roles={officeRoles}", editor)
            self.assertIn("OFFICE_ROLES.map(role=>", editor)
            self.assertIn("<ProjectFieldTeam", editor)
            self.assertIn("<ActiveProjectAdditionalMembers", editor)
        self.assertIn("onChange={changeOfficeRole}", drawer)
        self.assertIn("coreOfficeDescriptor(role,form,people,job,legacyCoreEditable)", drawer)
        self.assertIn("officeDescriptor(role,jisFields.get(role.key),jisValue(role.key),jis.canEdit)", drawer)
        self.assertIn("if(coreOwned||key==='surveyorITUserId'){const field=jisFields.get(key);if(field)jis.change(field,value);}", drawer)
        self.assertIn("else if(canEdit)updateField(key,value)", drawer)
        self.assertIn("officeDescriptor(role,field,field?getValue(field):null,canEdit)", pending)
        self.assertIn("onChange={(key,value)=>{const field=byKey.get(key);if(field)change(field,value);}}", pending)
        self.assertIn('aria-label="Riggs Team"', office_team)
        self.assertNotIn("onWrite={writeStaffing}", drawer)
        self.assertNotIn("fetch(", office_team)
        self.assertNotIn("/api/", office_team)
        self.assertNotIn("staffing/assign", office_team)
        self.assertNotIn("staffing/unassign", office_team)
        self.assertNotIn("CurrentSuperintendentEditor", office_team)
        self.assertNotIn("CurrentForemenEditor", office_team)
        self.assertNotIn(
            'hint="Superintendent staffing stays managed through the Operations staffing workflow."',
            drawer,
        )
        self.assertIn("FIELD STAFFING", organizer)
        self.assertNotIn("CurrentSuperintendentEditor", organizer)
        self.assertNotIn("CurrentForemenEditor", organizer)
        self.assertIn("CurrentAssignmentRow", organizer)
        self.assertIn("CurrentAssignmentStarter", organizer)
        self.assertIn("Current Start", organizer)
        self.assertIn("Indefinite", organizer)
        self.assertIn("+ Start Plan", organizer)
        self.assertIn("+ Add Plan", organizer)

    def test_project_team_dropdowns_are_role_scoped(self):
        drawer = (
            ROOT / "frontend/src/ActiveProjectEditDrawer.jsx"
        ).read_text()
        office_team = (
            ROOT / "frontend/src/ActiveProjectTeamSections.jsx"
        ).read_text()
        organizer = (
            ROOT / "frontend/src/ActiveProjectStaffingOrganizer.jsx"
        ).read_text()

        self.assertIn("<ActiveProjectOfficeTeam", drawer)
        # Role eligibility and ID types now belong to the adapters, not JSX.
        model = (ROOT / "frontend/src/activeProjectTeamModel.mjs").read_text()
        roles = re.search(r"export const OFFICE_ROLES\s*=\s*\[(.*?)\];", model, re.S)
        self.assertIsNotNone(roles)
        self.assertEqual(
            re.findall(r"key:\s*'([^']+)'\s*,\s*role:\s*'([^']+)'", roles.group(1)),
            [("pmITUserId", "PM"), ("apmITUserId", "APM"),
             ("peITUserId", "PE"), ("surveyorITUserId", "SURVEYOR")],
        )
        self.assertIn("String(p?.projectRole||'').toUpperCase()===role.role", model)
        self.assertIn("id:String(p.sharePointId)", model)
        self.assertIn("options:field?.options??[]", model)
        self.assertIn("canClear:field?.allowClear===true", model)
        self.assertIn("d.options.find(o=>o.id===id)", model)
        self.assertIn("if(!d?.canEdit)return {ok:false}", model)
        self.assertIn("options={selected.options}", office_team)
        self.assertIn("const result=officeSelection(r,id)", office_team)
        self.assertIn("if(disabled||!result.ok)return", office_team)
        self.assertIn("onChange(r.key,result.value)", office_team)
        # Behavioral identity/clear and render assertions are also executed by
        # the host's full Node suite (m9d5nSharedTeamContract/Render).
        # Field staffing continues using its separate role + EID filter.
        self.assertIn("person?.staffingRole", organizer)
        self.assertIn("role={role}", organizer)
        self.assertIn("disabled={option.disabled}", organizer)
        self.assertIn("employeeEidForValue", organizer)

    def test_organizer_component_preserves_multi_foreman_and_projection(self):
        source = (
            ROOT
            / "frontend/src/ActiveProjectStaffingOrganizer.jsx"
        ).read_text()

        self.assertIn("row.resourceRole === 'FOREMAN'", source)
        self.assertIn("row.isCognitoProjected", source)
        self.assertIn("row.isCognitoProjectedPerson", source)
        self.assertIn("row.assignedAt", source)
        self.assertIn("displayAssignmentDate(row.assignedAt)", source)
        self.assertNotIn("Operations assignment history", source)
        self.assertIn("Add Current Foreman", source)
        self.assertIn("End current", source)
        self.assertIn("Projected to Cognito", source)

    def test_frontend_wires_all_staffing_mutations(self):
        source = (
            ROOT
            / "frontend/src/ActiveProjectStaffingOrganizer.jsx"
        ).read_text()

        expected = (
            "path: '/staffing/assign'",
            "path: '/staffing/unassign'",
            "path: '/resource-schedule'",
            "path: `/resource-schedule/${row.scheduleId}`",
            "method: 'POST'",
            "method: 'PUT'",
            "method: 'DELETE'",
            "Save plan",
            "Update plan",
            "Remove plan",
        )

        for value in expected:
            self.assertIn(value, source)

    def test_new_plans_cannot_send_completed_status(self):
        source = (
            ROOT
            / "frontend/src/ActiveProjectStaffingOrganizer.jsx"
        ).read_text()

        self.assertIn(
            "{row.scheduleId && (",
            source,
        )
        self.assertIn(
            '<option value="COMPLETED">Completed</option>',
            source,
        )


    def test_staffing_editor_uses_app_dialog_and_stable_schedule_props(self):
        source = (
            ROOT
            / "frontend/src/ActiveProjectStaffingOrganizer.jsx"
        ).read_text()

        self.assertIn("BidLogConfirmDialog", source)
        self.assertNotIn("window.confirm(", source)
        self.assertIn("const superSchedules = useMemo(", source)
        self.assertIn("const foremanSchedules = useMemo(", source)
        self.assertIn("[schedules]", source)
        self.assertIn("requestConfirm={requestConfirm}", source)



if __name__ == "__main__":
    unittest.main()
