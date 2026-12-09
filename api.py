"""HTTP API for running Data Quality checks."""

from difflib import get_close_matches
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field, SecretStr
from sqlalchemy import inspect
from sqlalchemy.exc import NoSuchTableError, SQLAlchemyError

from utils.checks import (
    DQResult,
    check_completeness,
    check_validity_allowed_values,
    check_validity_pattern,
    check_validity_range,
)
from utils.connectors import DBConfig, create_db_engine, test_connection


app = FastAPI(
    title="Data Quality Tool API",
    description="Run data quality checks against MySQL, Oracle, and SQL Server.",
    version="0.1.0",
)
WEB_DIST = Path(__file__).parent / "web" / "dist"


class ConnectionInput(BaseModel):
    db_type: Literal["mysql", "oracle", "sqlserver"]
    host: str = Field(min_length=1)
    port: int = Field(gt=0, le=65535)
    user: str = Field(min_length=1)
    password: SecretStr
    database: str | None = None
    service_name: str | None = None
    odbc_driver: str = "ODBC Driver 18 for SQL Server"


class CompletenessRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    connection: ConnectionInput
    table: str = Field(min_length=1)
    column: str = Field(min_length=1)
    schema_name: str | None = Field(default=None, alias="schema")
    check_blank_strings: bool = False
    threshold: float = Field(default=100.0, ge=0, le=100)


RuleValue = str | int | float


class ValidityRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    connection: ConnectionInput
    table: str = Field(min_length=1)
    column: str = Field(min_length=1)
    schema_name: str | None = Field(default=None, alias="schema")
    rule_type: Literal["allowed_values", "range", "pattern"]
    allowed_values: list[RuleValue] | None = None
    min_value: RuleValue | None = None
    max_value: RuleValue | None = None
    pattern: str | None = None
    threshold: float = Field(default=100.0, ge=0, le=100)


@app.get("/health")
def health() -> dict[str, str]:
    """Basic API liveness check; it does not connect to a database."""
    return {"status": "ok"}


@app.post("/checks/completeness")
def run_completeness(request: CompletenessRequest) -> dict:
    """Count NULLs, and optionally blank strings, in one table column."""
    engine = _build_engine(request.connection)
    try:
        result = check_completeness(
            engine,
            table_name=request.table,
            col_name=request.column,
            schema=request.schema_name,
            check_blank_strings=request.check_blank_strings,
            threshold=request.threshold,
        )
        return _result_payload(result, request.threshold)
    except HTTPException:
        raise
    except (SQLAlchemyError, ValueError) as exc:
        # Driver exceptions may expose connection details; keep the client response generic.
        raise HTTPException(
            status_code=400,
            detail="The check could not be completed. Verify the table, column, schema, and database permissions.",
        ) from exc
    finally:
        engine.dispose()


def _build_engine(connection: ConnectionInput):
    """Create and verify a DB engine, converting connection errors to HTTP errors."""
    if connection.db_type == "oracle" and not connection.service_name:
        raise HTTPException(status_code=422, detail="service_name is required for Oracle connections.")

    config = DBConfig(
        db_type=connection.db_type,
        host=connection.host,
        port=connection.port,
        user=connection.user,
        password=connection.password.get_secret_value(),
        database=connection.database,
        service_name=connection.service_name,
        odbc_driver=connection.odbc_driver,
    )
    try:
        engine = create_db_engine(config)
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Could not create database connection.") from exc

    if not test_connection(engine):
        engine.dispose()
        raise HTTPException(status_code=400, detail="Could not connect to the database.")
    return engine


def _result_payload(result: DQResult, threshold: float) -> dict:
    return {
        "status": "PASS" if result.passed else "FAIL",
        "dimension": result.dimension,
        "check_name": result.check_name,
        "table": result.table,
        "column": result.column,
        "total_rows": result.total_rows,
        "valid_rows": result.valid_rows,
        "failed_rows": result.failed_rows,
        "pass_rate": round(result.pass_rate, 2),
        "threshold": threshold,
        "details": result.details,
    }


def _validate_target_column(engine, table_name: str, column_name: str, schema: str | None) -> None:
    """Give callers a useful message for a missing table or column."""
    try:
        columns = inspect(engine).get_columns(table_name, schema=schema)
    except NoSuchTableError as exc:
        qualified_table = f"{schema}.{table_name}" if schema else table_name
        raise HTTPException(status_code=404, detail=f"Table '{qualified_table}' was not found.") from exc

    available = [item["name"] for item in columns]
    if column_name not in available:
        qualified_table = f"{schema}.{table_name}" if schema else table_name
        matches = get_close_matches(column_name, available, n=3, cutoff=0.45)
        suggestion = f" Did you mean '{matches[0]}'?" if matches else ""
        visible = ", ".join(available)
        raise HTTPException(
            status_code=422,
            detail=(
                f"Column '{column_name}' was not found in table '{qualified_table}'."
                f"{suggestion} Available columns: {visible}"
            ),
        )


@app.post("/checks/validity")
def run_validity(request: ValidityRequest) -> dict:
    """Run an allowed-values, inclusive range, or SQL LIKE validity check."""
    if request.rule_type == "allowed_values" and not request.allowed_values:
        raise HTTPException(status_code=422, detail="allowed_values must contain at least one value.")
    if request.rule_type == "range" and request.min_value is None and request.max_value is None:
        raise HTTPException(status_code=422, detail="Provide min_value, max_value, or both for a range check.")
    if request.rule_type == "pattern" and not request.pattern:
        raise HTTPException(status_code=422, detail="pattern is required for a pattern check.")

    engine = _build_engine(request.connection)
    try:
        _validate_target_column(engine, request.table, request.column, request.schema_name)
        common = {
            "engine": engine,
            "table_name": request.table,
            "col_name": request.column,
            "schema": request.schema_name,
            "threshold": request.threshold,
        }
        if request.rule_type == "allowed_values":
            result = check_validity_allowed_values(
                **common,
                allowed_values=request.allowed_values or [],
            )
        elif request.rule_type == "range":
            result = check_validity_range(
                **common,
                min_val=request.min_value,
                max_val=request.max_value,
            )
        else:
            result = check_validity_pattern(
                **common,
                like_pattern=request.pattern or "",
            )
        return _result_payload(result, request.threshold)
    except HTTPException:
        raise
    except (SQLAlchemyError, ValueError) as exc:
        raise HTTPException(
            status_code=400,
            detail="The check could not be completed. Verify the rule and database permissions.",
        ) from exc
    finally:
        engine.dispose()


app.mount("/", StaticFiles(directory=WEB_DIST, html=True, check_dir=False), name="web")
