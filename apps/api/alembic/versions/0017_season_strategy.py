"""Reviewed season strategies, separate from calendar sessions."""
from alembic import op
import sqlalchemy as sa

revision = "0017_season_strategy"
down_revision = "0016_coach_turns"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "season_strategies",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("athlete_id", sa.Uuid(), sa.ForeignKey("athletes.id", ondelete="CASCADE"), nullable=False),
        sa.Column("state", sa.String(16), nullable=False),
        sa.Column("basis", sa.JSON(), nullable=False),
        sa.Column("proposal", sa.JSON(), nullable=False),
        sa.Column("model", sa.String(128), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_season_strategies_athlete_id", "season_strategies", ["athlete_id"])


def downgrade():
    op.drop_table("season_strategies")
