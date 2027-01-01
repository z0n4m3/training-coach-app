"""Reviewable plan adjustments and shared public research cache."""
from alembic import op
import sqlalchemy as sa
revision = "0019_adaptive_coach"
down_revision = "0018_weekly_plan"
branch_labels = None
depends_on = None

def upgrade():
    op.create_table("research_cache",
        sa.Column("id",sa.String(32),primary_key=True),
        sa.Column("attempted_at",sa.DateTime(timezone=True),nullable=True),
        sa.Column("topics",sa.JSON(),nullable=False))
    op.create_table("plan_adjustments",
        sa.Column("id",sa.Uuid(),primary_key=True),
        sa.Column("athlete_id",sa.Uuid(),sa.ForeignKey("athletes.id",ondelete="CASCADE"),nullable=False),
        sa.Column("week_start",sa.Date(),nullable=False),
        sa.Column("state",sa.String(16),nullable=False),
        sa.Column("fingerprint",sa.String(64),nullable=False),
        sa.Column("proposal",sa.JSON(),nullable=False),
        sa.Column("model",sa.String(128),nullable=False),
        sa.Column("created_at",sa.DateTime(timezone=True),nullable=False))
    op.create_index("ix_plan_adjustments_athlete_id","plan_adjustments",["athlete_id"])

def downgrade():
    op.drop_table("plan_adjustments")
    op.drop_table("research_cache")
