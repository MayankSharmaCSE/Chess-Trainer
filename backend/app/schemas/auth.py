from datetime import datetime

from pydantic import BaseModel, EmailStr, Field


class SignupIn(BaseModel):
    username: str = Field(min_length=3, max_length=30, pattern=r"^[A-Za-z0-9_-]+$")
    email: EmailStr
    password: str = Field(min_length=8, max_length=72)


class LoginIn(BaseModel):
    identifier: str = Field(min_length=1, max_length=255)  # email or username
    password: str = Field(min_length=1, max_length=72)


class UserOut(BaseModel):
    id: int
    username: str
    email: str
    created_at: datetime
    avatar_url: str | None = None  # data:image/...;base64 profile picture

    model_config = {"from_attributes": True}


class AvatarIn(BaseModel):
    # data:image/(png|jpeg|webp);base64,... — validated in the route.
    image: str = Field(min_length=32, max_length=400_000)


class TokenOut(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserOut


class ForgotPasswordIn(BaseModel):
    identifier: str = Field(min_length=1, max_length=255)  # email or username


class ResetTokenIn(BaseModel):
    token: str = Field(min_length=20, max_length=200)


class ResetPasswordIn(ResetTokenIn):
    password: str = Field(min_length=8, max_length=72)  # same rules as signup
