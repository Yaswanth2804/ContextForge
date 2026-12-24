import {
  IsString,
  IsEmail,
  IsUUID,
  IsOptional,
  IsObject,
  IsIn,
  IsBoolean,
  Length,
  Matches,
  IsArray,
  ArrayUnique,
  ArrayMaxSize,
} from 'class-validator';

export class Forgot {
  @IsEmail() email: string;
}
export class Reset {
  @Matches(/^[a-f0-9]{64}$/) token: string;
  @Length(8, 72) password: string;
}
export class Profile {
  @IsOptional() @Length(1, 100) firstName?: string;
  @IsOptional() @Length(1, 100) lastName?: string;
  @IsOptional() @Length(1, 2000000) avatar?: string;
}
export class PasswordChange {
  @IsString() currentPassword: string;
  @Length(8, 72) newPassword: string;
}
export class NewChat {
  @IsUUID() workspaceId: string;
  @IsOptional() @Length(1, 250) title?: string;
}
export class MessageInput {
  @Length(1, 32000) content: string;
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(100)
  @IsUUID('all', { each: true })
  documentIds?: string[];
}
export class NewWorkspace {
  @Length(1, 150) name: string;
  @IsOptional() @Length(0, 2000) description?: string;
}
export class WorkspaceEdit {
  @IsOptional() @Length(1, 150) name?: string;
  @IsOptional() @Length(0, 2000) description?: string;
  @IsOptional() @IsObject() settings?: object;
}
export class Invite extends Forgot {
  @IsIn(['MEMBER', 'ADMIN', 'VIEWER', 'EDITOR']) role: string;
}
export class UserEdit {
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsIn(['USER', 'ADMIN', 'SUPER_ADMIN']) role?: string;
}
