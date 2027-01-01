"""Idempotent capture of one laboratory test, possibly with multiple meters."""
from alembic import op
import sqlalchemy as sa

revision = "0021_test_lab_capture"
down_revision = "0020_session_quality"
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table("performance_tests") as batch:
        batch.add_column(sa.Column("capture_key", sa.String(64), nullable=True))
        batch.add_column(sa.Column("voided_at", sa.DateTime(timezone=True), nullable=True))
        batch.add_column(sa.Column("void_reason", sa.Text(), nullable=True))
        batch.create_unique_constraint("uq_performance_test_capture", ["athlete_id", "capture_key"])


def downgrade():
    with op.batch_alter_table("performance_tests") as batch:
        batch.drop_constraint("uq_performance_test_capture", type_="unique")
        batch.drop_column("capture_key")
        batch.drop_column("voided_at")
        batch.drop_column("void_reason")
