"""Athlete-owned preferences and dated coaching notes."""
import sqlalchemy as sa
from alembic import op

revision = "0015_coaching_profile"
down_revision = "0014_coach_decisions"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "coaching_profiles",
        sa.Column("athlete_id", sa.Uuid(), sa.ForeignKey("athletes.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("preferences", sa.JSON(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )


def downgrade():
    op.drop_table("coaching_profiles")
