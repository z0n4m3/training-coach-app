"""Reviewed weekly workout proposals."""
from alembic import op
import sqlalchemy as sa

revision = "0018_weekly_plan"
down_revision = "0017_season_strategy"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "weekly_plans",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("athlete_id", sa.Uuid(), sa.ForeignKey("athletes.id", ondelete="CASCADE"), nullable=False),
        sa.Column("week_start", sa.Date(), nullable=False),
        sa.Column("state", sa.String(16), nullable=False),
        sa.Column("fingerprint", sa.String(64), nullable=False),
        sa.Column("proposal", sa.JSON(), nullable=False),
        sa.Column("model", sa.String(128), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_weekly_plans_athlete_id", "weekly_plans", ["athlete_id"])


def downgrade():
    op.drop_table("weekly_plans")
