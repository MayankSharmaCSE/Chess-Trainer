"""Test helper: make directly-inserted synced games owned by the user.

The game library and personal statistics only count synced games linked to
one of the user's connected accounts whose username played them
(app/services/ownership.py). Fixtures that insert ``Game`` rows by hand
call ``own_games`` before committing to give them that owner.
"""

from sqlalchemy.orm import Session

from app.models.account import ConnectedAccount
from app.models.game import Game
from app.services.ownership import SYNC_PLATFORMS


def own_games(db: Session, user_id: int) -> None:
    db.flush()
    accounts: dict[str, ConnectedAccount] = {
        a.platform: a for a in db.query(ConnectedAccount).filter(ConnectedAccount.user_id == user_id)
    }
    for g in db.query(Game).filter(Game.user_id == user_id, Game.platform.in_(SYNC_PLATFORMS)):
        acct = accounts.get(g.platform)
        if acct is None:
            name = f"owner{user_id}{g.platform}"
            acct = ConnectedAccount(user_id=user_id, platform=g.platform,
                                    platform_username=name, platform_username_norm=name)
            db.add(acct)
            db.flush()
            accounts[g.platform] = acct
        if g.account_id is None:
            g.account_id = acct.id
        if acct.platform_username_norm not in {(g.white_username or "").lower(), (g.black_username or "").lower()}:
            if g.user_color == "black":
                g.black_username = acct.platform_username
            else:
                g.white_username = acct.platform_username
    db.flush()
