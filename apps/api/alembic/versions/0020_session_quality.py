"""Deterministic analysis of cycling streams."""
from alembic import op
import sqlalchemy as sa

revision = "0020_session_quality"
down_revision = "0019_adaptive_coach"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "session_quality",
        sa.Column("canonical_session_id", sa.Uuid(), sa.ForeignKey(
            "canonical_sessions.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("fingerprint", sa.String(64), nullable=False),
        sa.Column("result", sa.JSON(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )


def downgrade():
    op.drop_table("session_quality")
