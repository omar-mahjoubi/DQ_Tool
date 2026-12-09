"""HTTP API for running Data Quality checks."""

from typing import Literal
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, Field, SecretStr
from sqlalchemy.exc import SQLAlchemyError

from utils.checks import check_completeness
from utils.connectors import DBConfig, create_db_engine, test_connection


app = FastAPI(
    title="Data Quality Tool API",
    description="Run data quality checks against MySQL, Oracle, and SQL Server.",
    version="0.1.0",
)
WEB_PAGE = Path(__file__).parent / "web" / "index.html"


@app.get("/", include_in_schema=False)
def web_interface() -> FileResponse:
    """Serve the small browser interface for the completeness endpoint."""
    return FileResponse(WEB_PAGE)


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


@app.get("/health")
def health() -> dict[str, str]:
    """Basic API liveness check; it does not connect to a database."""
    return {"status": "ok"}


@app.post("/checks/completeness")
def run_completeness(request: CompletenessRequest) -> dict:
    """Count NULLs, and optionally blank strings, in one table column."""
    connection = request.connection
    if connection.db_type == "oracle" and not connection.service_name:
        raise HTTPException(
            status_code=422,
            detail="service_name is required for Oracle connections.",
        )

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
    except (ValueError, SQLAlchemyError) as exc:
        raise HTTPException(status_code=400, detail="Could not create database connection.") from exc

    try:
        if not test_connection(engine):
            raise HTTPException(status_code=400, detail="Could not connect to the database.")

        result = check_completeness(
            engine,
            table_name=request.table,
            col_name=request.column,
            schema=request.schema_name,
            check_blank_strings=request.check_blank_strings,
            threshold=request.threshold,
        )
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
            "threshold": request.threshold,
            "details": result.details,
        }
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
