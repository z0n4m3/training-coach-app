"""Local coach conversation and memory approvals."""
import sqlalchemy as sa
from alembic import op

revision = "0016_coach_turns"
down_revision = "0015_coaching_profile"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "coach_turns",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("athlete_id", sa.Uuid(), sa.ForeignKey("athletes.id", ondelete="CASCADE"), nullable=False),
        sa.Column("question", sa.Text(), nullable=False),
        sa.Column("answer", sa.Text(), nullable=False),
        sa.Column("model", sa.String(128), nullable=False),
        sa.Column("proposal", sa.JSON()),
        sa.Column("state", sa.String(20), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_coach_turns_athlete_id", "coach_turns", ["athlete_id"])


def downgrade():
    op.drop_table("coach_turns")
