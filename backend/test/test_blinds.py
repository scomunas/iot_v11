import json
import os
import sys
import asyncio
from pathlib import Path

# Add backend directory to sys.path
BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))

from fastapi.testclient import TestClient
from app.main import app, API_KEY
from app.scheduler import fn_move_blind


def test_move_blind_direct():
    """Test fn_move_blind directly (move/clamp/not_before logic)."""
    print("Testing fn_move_blind directly...")
    result = asyncio.run(
        fn_move_blind(
            data={"entity": "cover.living_room_blind", "position": 45}
        )
    )
    assert "cover.living_room_blind" in result
    assert "45%" in result
    print("PASS: fn_move_blind directly executed:", result)

    # Test clamping
    result_clamped = asyncio.run(
        fn_move_blind(
            data={"entity_id": "cover.bedroom_blind", "position": 150}
        )
    )
    assert "100%" in result_clamped
    print("PASS: fn_move_blind position clamped to 100%:", result_clamped)

    # Test not_before in the past / equal to now -> moves immediately
    result_past = asyncio.run(
        fn_move_blind(
            data={"entity": "cover.living_room_blind", "position": 20, "not_before": "00:01"}
        )
    )
    assert "Moved blind" in result_past
    print("PASS: fn_move_blind with past not_before executed immediately:", result_past)

    # Test not_before in future -> defers and creates one-time schedule
    from datetime import datetime, timedelta
    from app.scheduler import APP_TIMEZONE
    future_time = datetime.now(APP_TIMEZONE) + timedelta(hours=2)
    future_hour_str = future_time.strftime("%H:%M")

    result_deferred = asyncio.run(
        fn_move_blind(
            name="Test Event Blind Deferred",
            use_case="move_blind",
            data={"entity": "cover.living_room_blind", "position": 75, "not_before": future_hour_str}
        )
    )
    assert "deferred until" in result_deferred
    assert future_hour_str in result_deferred
    print("PASS: fn_move_blind with future not_before deferred:", result_deferred)

    # Verify one-time schedule was created in DB
    from app.database import db_list_schedules, db_delete_schedule
    all_schedules = db_list_schedules()
    deferred_sched = next((s for s in all_schedules if "Test Event Blind Deferred" in s["name"] and s["type"] == "one-time"), None)
    assert deferred_sched is not None, "One-time schedule should be created"
    parsed_sched_data = json.loads(deferred_sched["data"])
    assert parsed_sched_data["entity"] == "cover.living_room_blind"
    assert parsed_sched_data["position"] == 75
    assert parsed_sched_data["not_before"] == ""
    print("PASS: Created one-time schedule verified with not_before blank:", deferred_sched)

    # Clean up the test one-time schedule
    db_delete_schedule(deferred_sched["id"])
    print("PASS: Cleaned up deferred test schedule")


def test_blinds_use_case_and_schedule():
    import time
    with TestClient(app) as client:
        headers = {"X-API-Key": API_KEY}

        # 1. Verify move_blind is registered in available_functions
        uc_resp = client.get("/use-cases", headers=headers)
        assert uc_resp.status_code == 200
        available_ids = [f["id"] for f in uc_resp.json()["available_functions"]]
        assert "move_blind" in available_ids
        print("PASS: 'move_blind' is available in system functions")

        # 2. Create use case for blind
        uc_name = f"living_room_blind_control_{int(time.time() * 1000)}"
        create_uc_resp = client.post(
            "/use-cases",
            json={
                "name": uc_name,
                "function_name": "move_blind",
                "description": "Moves living room blind to set position",
            },
            headers=headers,
        )
        assert create_uc_resp.status_code == 201, f"Failed to create use case: {create_uc_resp.text}"
        uc_id = create_uc_resp.json()["use_case"]["id"]
        print("PASS: Created use case with ID:", uc_id)

        # 3. Test execution of the blind use case via /use-cases/{id}/test
        test_exec_resp = client.post(
            f"/use-cases/{uc_id}/test",
            json={"data": {"entity": "cover.living_room_blind", "position": 80}},
            headers=headers,
        )
        assert test_exec_resp.status_code == 200, f"Failed execution: {test_exec_resp.text}"
        test_res_data = test_exec_resp.json()
        assert "cover.living_room_blind" in str(test_res_data.get("result"))
        assert "80%" in str(test_res_data.get("result"))
        print("PASS: Tested use case execution:", test_res_data["message"])

        # 4. Create a schedule with data field for moving blind
        blind_data = json.dumps({"entity": "cover.living_room_blind", "position": 100})
        create_sched_resp = client.post(
            "/schedules",
            json={
                "name": f"Morning Open Blinds {int(time.time())}",
                "type": "recurrent",
                "trigger_spec": "0 7 * * *",
                "use_case": uc_name,
                "data": blind_data,
            },
            headers=headers,
        )
        assert create_sched_resp.status_code == 201, f"Failed to create schedule: {create_sched_resp.text}"
        sched = create_sched_resp.json()["schedule"]
        sched_id = sched["id"]
        assert "data" in sched
        assert "cover.living_room_blind" in sched["data"]
        print("PASS: Created schedule for blind with data field, ID:", sched_id)

        # 5. Clean up
        del_sched = client.delete(f"/schedules/{sched_id}", headers=headers)
        assert del_sched.status_code == 200
        del_uc = client.delete(f"/use-cases/{uc_id}", headers=headers)
        assert del_uc.status_code == 200
        print("PASS: Cleaned up test schedule and use case")


def test_move_blind_rain_capping():
    """Test per-blind rain height capping based on active 'rain' event definitions."""
    from unittest.mock import patch
    from app.database import (
        db_create_event_definition,
        db_delete_event_definition,
    )

    print("\nTesting fn_move_blind per-blind rain capping...")

    # Create two rain event definitions for cover.test_rain_cap (40% and 20%)
    def1 = db_create_event_definition(
        name="Test Rain Cap 40",
        event_type="rain",
        parameter="start",
        use_case="move_blind",
        data=json.dumps({"entity_id": "cover.test_rain_cap", "position": 40}),
        holiday="all_days",
        is_active=1,
    )
    def2 = db_create_event_definition(
        name="Test Rain Cap 20",
        event_type="rain",
        parameter="start",
        use_case="move_blind",
        data=json.dumps({"entity_id": "cover.test_rain_cap", "position": 20}),
        holiday="all_days",
        is_active=1,
    )
    # Inactive rain event for cover.test_no_rain_cap -> should NOT restrict
    def_inactive = db_create_event_definition(
        name="Test Rain Inactive",
        event_type="rain",
        parameter="start",
        use_case="move_blind",
        data=json.dumps({"entity_id": "cover.test_no_rain_cap", "position": 0}),
        holiday="all_days",
        is_active=0,
    )

    try:
        rain_on = {"device_id": 1, "name": "Lluvia", "entity_id": "binary_sensor.rain", "state": "on"}

        # 1. Blind without active rain event moves freely to 100% even when raining
        with patch("app.scheduler.check_rain_detected", return_value=rain_on):
            res_free = asyncio.run(
                fn_move_blind(data={"entity": "cover.test_no_rain_cap", "position": 100})
            )
            assert "100%" in res_free, f"Expected unrestricted 100%, got: {res_free}"
            print("PASS: Blind without active rain event moves to 100% during rain:", res_free)

            # 2. Blind with multiple active rain events (40% & 20%) caps 80% -> 20%
            res_capped = asyncio.run(
                fn_move_blind(data={"entity": "cover.test_rain_cap", "position": 80})
            )
            assert "20%" in res_capped, f"Expected capped 20%, got: {res_capped}"
            print("PASS: Blind with multiple rain events capped 80% -> 20%:", res_capped)

            # 3. Target below cap (10% <= 20%) moves to 10%
            res_below = asyncio.run(
                fn_move_blind(data={"entity": "cover.test_rain_cap", "position": 10})
            )
            assert "10%" in res_below, f"Expected 10%, got: {res_below}"
            print("PASS: Target below rain limit moves normally to 10%:", res_below)

        # 4. When dry, blind with rain events moves freely to 80%
        with patch("app.scheduler.check_rain_detected", return_value=None):
            res_dry = asyncio.run(
                fn_move_blind(data={"entity": "cover.test_rain_cap", "position": 80})
            )
            assert "80%" in res_dry, f"Expected 80% when dry, got: {res_dry}"
            print("PASS: When dry, blind moves freely to 80%:", res_dry)
    finally:
        for d in (def1, def2, def_inactive):
            try:
                db_delete_event_definition(d["id"])
            except Exception:
                pass


if __name__ == "__main__":
    test_move_blind_direct()
    test_blinds_use_case_and_schedule()
    test_move_blind_rain_capping()
    print("\nAll blinds executable function tests passed successfully!")
